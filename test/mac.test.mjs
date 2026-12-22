import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMac, createMacAdapter, macChangeVersion, macDataRoot, macLaunch, macNative, macVersions } from '../lib/mac.mjs';

// No external commands, access to installed apps or system temp folders, even on macOS.
const here = fileURLToPath(new URL('../', import.meta.url));
const official = 'com.anthropic.claudefordesktop', version = '19.9903.1';
const guid = 'aa017378-5d22-4202-9113-acec745604af';
const web = 'ion-dist.asar', main = 'app.asar', switchName = '.mp-desktop-tools.json';
const unpacked = 'app.asar.unpacked/native/module.node';
const info = app => join(app, 'Contents', 'Info.plist');
const exe = app => join(app, 'Contents', 'MacOS', 'Claude');
const resources = app => join(app, 'Contents', 'Resources');
const get = async path => JSON.parse(await readFile(path, 'utf8'));
const put = (path, obj) => writeFile(path, JSON.stringify(obj));
const missing = path => assert.rejects(lstat(path), { code: 'ENOENT' });

async function asar(dir, file, locales, desktop = false) {
  let count = 0;
  const entry = () => ({ size: 2, offset: String(count++ * 2) });
  const files = Object.fromEntries(locales.map(name => [name + '.json', entry()]));
  const tree = { files: { i18n: { files } } };
  if (file === web) {
    tree.files['index.html'] = entry(); tree.files['frame-shell.html'] = entry();
    files.dynamic = { files: { 'en-US.json': entry() } };
    files['frame-shell'] = { files: { 'fr-FR.json': entry() } };
  }
  const root = file === main ? { files: { resources: tree } } : tree;
  if (desktop) root.files['synthetic-tools.js'] = entry();
  const header = Buffer.from(JSON.stringify(root));
  const h = 8 + Math.ceil(header.length / 4) * 4, bytes = Buffer.alloc(8 + h);
  [4, h, h - 4, header.length].forEach((n, i) => bytes.writeUInt32LE(n, i * 4));
  header.copy(bytes, 16);
  await writeFile(join(dir, file), Buffer.concat([bytes, Buffer.from('{}'.repeat(count))]), { flag: 'wx' });
  return createHash('sha256').update(header).digest('hex');
}

async function setup(t, userInstall = false) {
  const dir = await mkdtemp(join(here, '.mp-mac-test-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const home = join(dir, '测试用户 A'), system = join(dir, 'system');
  const app = join(userInstall ? home : system, 'Applications', 'Claude.app');
  const base = join(home, 'Applications', 'Magpie Claude 3P');
  const data = join(home, 'Library', 'Application Support', 'Claude-3p');
  const lib = join(data, 'configLibrary'), profile = join(lib, guid + '.json');
  const icon = join(dir, 'input.icns');
  const original = { inferenceProvider: 'gateway', unrelated: 'private-placeholder' };
  for (const folder of [lib, resources(app), join(app, 'Contents', 'MacOS'), join(app, 'Contents', '_CodeSignature')]) {
    await mkdir(folder, { recursive: true });
  }
  await put(join(data, 'claude_desktop_config.json'), { deploymentMode: 'custom-3p' });
  await put(join(lib, '_meta.json'), { appliedId: guid });
  await put(profile, original);
  await put(join(data, 'config.json'), { locale: 'en-US' });
  await mkdir(dirname(join(resources(app), unpacked)), { recursive: true });
  await writeFile(join(resources(app), unpacked), 'unchanged native resource');
  await writeFile(icon, Buffer.from('icns\0\0\0\x0ctest'));
  await writeFile(exe(app), 'original executable');
  await writeFile(join(app, 'Contents', '_CodeSignature', 'CodeResources'), 'synthetic resource seal');
  const table = {};
  for (const file of [main, web]) {
    const hash = await asar(resources(app), file, file === main ? ['en-US', 'zh-Hans', 'zh-Hant'] : ['en-US']);
    table['Resources/' + file] = { algorithm: 'SHA256', hash };
  }
  const props = { CFBundleIdentifier: official, CFBundleExecutable: 'Claude', CFBundleShortVersionString: version,
    CFBundleName: 'Claude', CFBundleIconName: 'Original', CFBundleURLTypes: [{}], CFBundleDocumentTypes: [{}], ElectronAsarIntegrity: table };
  await put(info(app), props);

  const state = { running: '', enrollment: 'Enrolled via DEP: No\nMDM enrollment: No\n', opens: [], signs: 0, copies: 0 };
  async function run(program, args) {
    const dest = args.at(-1);
    await state.onRun?.(program, args);
    switch (program) {
      case '/usr/bin/profiles': return state.enrollment;
      case '/usr/bin/lipo':
        assert.ok(dest.startsWith(base + sep) && dest.endsWith(join('MacOS', 'Claude')));
        assert.deepEqual(args.slice(0, 2), ['-verify_arch', userInstall ? 'x86_64' : 'arm64']);
        if (state.badArch) throw Error('incompatible architecture');
        return '';
      case '/bin/ps':
        assert.equal(dest, 'comm=');
        if (state.psError) throw Error('unavailable');
        return '/usr/bin/node\n' + state.running;
      case '/usr/sbin/spctl':
        assert.deepEqual(args, ['--assess', '--type', 'execute', app]);
        if (state.denied) throw Error('not approved');
        return '';
      case '/usr/bin/ditto':
        assert.equal(args.at(-2), app); assert.ok(dest.startsWith(base + sep) && args.includes('--qtn'));
        state.copies++;
        await cp(app, dest, { recursive: true, errorOnExist: true, force: false });
        return '';
      case '/usr/bin/plutil': {
        if (args[0] === '-convert') return readFile(dest, 'utf8');
        assert.ok(dest.startsWith(base + sep));
        const content = await get(dest), [action, key, type, value] = args;
        assert.equal(Object.hasOwn(content, key), action !== '-insert');
        if (action === '-remove') delete content[key];
        else content[key] = type === '-json' ? JSON.parse(value) : value;
        await put(dest, content);
        return '';
      }
      case '/usr/bin/codesign': {
        if (args.includes('--sign')) {
          assert.ok(dest.startsWith(base + sep) && !args.includes('--deep'));
          assert.equal(args[args.indexOf('--sign') + 1], '-');
          assert.ok(args.includes('--timestamp=none'));
          state.signs++;
          if (state.signError) throw Error('system denied');
          await writeFile(exe(dest), 'local signature');
        } else {
          assert.ok(['--verify', '--deep', '--strict', '--all-architectures'].every(k => args.includes(k)));
          const requirement = args.find(arg => arg.startsWith('-R='));
          if ((await get(info(dest))).CFBundleIdentifier === official) {
            assert.ok(requirement.includes('anchor apple generic') && requirement.includes(official) && requirement.includes('Q6L2SF6YDW'));
            if (state.untrusted) throw Error('unsigned');
          } else if (state.badLocal) throw Error('local signature mismatch');
        }
        return '';
      }
      case '/usr/bin/open':
        assert.equal(args.length, 1);
        state.opens.push(dest);
        if (dest.endsWith('.app')) state.running = exe(dest);
        return '';
      default: assert.fail('unexpected program ' + program);
    }
  }
  const user = { homedir: home, uid: process.getuid?.() ?? 501, username: 'sample' };
  async function transformDesktop(input, out) {
    assert.deepEqual(input, await readFile(join(resources(app), main)));
    assert.ok(out.startsWith(base + sep));
    await missing(out);
    if (state.desktopError) throw Error('unsupported interface');
    const hash = await asar(dirname(out), main, ['en-US', 'zh-Hans', 'zh-Hant'], !state.noChange);
    return state.wrongHeader ? '0'.repeat(64) : hash;
  }
  const host = { system, user, arch: userInstall ? 'x64' : 'arm64', run };
  const adapter = createMacAdapter({ ...host, transformDesktop });
  const transform = async ({ source, output }) => {
    assert.equal(source, resources(app)); assert.ok(output.startsWith(base + sep));
    await missing(join(output, web));
    assert.deepEqual(await readFile(join(output, main)), await readFile(join(source, main)));
    const hash = await asar(output, web, ['en-US', 'zh-Hans', 'zh-Hant']);
    return { matched: 10, total: 12, traditional: 9, dynamic: 2, hash };
  };
  return { ...adapter, build: (fn = transform) => adapter.build({ transform: fn, icon }), transform,
    buildWithDefault: () => createMacAdapter(host).build({ transform, icon }),
    icon, state, app, system, base, data, profile, original, props, probe: () => adapter.native('--probe'),
    asArch: arch => createMacAdapter({ ...host, arch, transformDesktop }) };
}

test('production operations cannot use Windows or Linux as a macOS host', { skip: process.platform === 'darwin' }, async () => {
  assert.ok(macDataRoot().endsWith(join('Library', 'Application Support', 'Claude-3p')));
  await assert.rejects(macNative('--probe'), /macOS/);
  await assert.rejects(macLaunch('open'), /macOS/);
  await assert.rejects(buildMac({}), /macOS/);
  await assert.rejects(macVersions(), /macOS/);
  await assert.rejects(macChangeVersion('remove', '0'.repeat(64)), /macOS/);
});

test('probe is read-only; native operations and directories are allowlisted', async t => {
  const f = await setup(t);
  assert.deepEqual(await f.probe(), {
    platform: 'darwin', win11: false, arch: 'arm64', version, managed: false, active: true, installed: true, supported: true,
    running: false, officialRunning: false, editionRunning: false, otherEditionRunning: false, hints: false,
    chinese: true, webChinese: false, webTraditional: false, editionReady: false, editionTools: false, toolsSwitch: false,
    editionManagement: false, editionMatched: 0, traditionalMatched: 0
  });
  assert.deepEqual(await f.native('--resources'), { version, resources: resources(f.app) });
  assert.equal((await f.native('--verify-edition')).ok, false);
  assert.equal((await f.native('--check-dictionary')).ok, false);
  await assert.rejects(f.native('--arbitrary'));
  await assert.rejects(f.native('--original'));
  await assert.rejects(f.launch('original'), /不支持/);
  await assert.rejects(f.launch('assist'));
  await assert.rejects(f.launch(f.app));
  await missing(f.base);
  await f.launch('data'); await f.launch('showCatalog');
  assert.deepEqual(f.state.opens, [f.data, here]);
});

test('both local archives are rebuilt and signed, preserving the source, external switch and user configuration', async t => {
  const f = await setup(t, true);
  const before = await readFile(join(resources(f.app), web)), oldMain = await readFile(join(resources(f.app), main));
  await mkdir(f.base, { mode: 0o700 });
  const switchFile = join(f.base, switchName);
  await writeFile(switchFile, '{ "enabled": false }');
  const userFiles = [switchFile, f.profile, join(f.data, 'config.json'), join(f.data, 'configLibrary', '_meta.json'),
    join(f.data, 'claude_desktop_config.json')];
  const snapshot = () => Promise.all(userFiles.map(path => readFile(path)));
  const userState = await snapshot();
  const result = await f.build();
  assert.deepEqual(f.state.opens, []); assert.equal(f.state.signs, 1);
  assert.equal(result.version, version);
  const local = await get(info(result.app));
  assert.notEqual(local.CFBundleIdentifier, official);
  assert.equal(local.CFBundleURLTypes, undefined); assert.equal(local.CFBundleDocumentTypes, undefined);
  assert.equal(local.CFBundleIconName, undefined);
  assert.deepEqual(await readFile(join(resources(result.app), local.CFBundleIconFile)), await readFile(f.icon));
  assert.equal(local.ElectronAsarIntegrity['Resources/' + web].hash, result.hash);
  assert.equal(local.ElectronAsarIntegrity['Resources/' + main].hash, result.mainHash);
  assert.notEqual(result.mainHash, f.props.ElectronAsarIntegrity['Resources/' + main].hash);
  assert.equal(local.MagpieDesktopTools, 'local-tools-v2');
  assert.deepEqual(await readFile(join(resources(f.app), main)), oldMain);
  assert.deepEqual(await readFile(join(resources(result.app), unpacked)), await readFile(join(resources(f.app), unpacked)));
  assert.equal(resolve(resources(result.app), '../../../..', switchName), switchFile);
  assert.deepEqual(await snapshot(), userState);
  assert.deepEqual(await get(info(f.app)), f.props);
  assert.equal(await readFile(exe(f.app), 'utf8'), 'original executable');
  assert.deepEqual(await readFile(join(resources(f.app), web)), before);
  assert.equal(await readFile(f.profile, 'utf8'), JSON.stringify(f.original));
  const status = await f.probe();
  assert.equal(status.arch, 'x64'); assert.equal(status.editionReady, true); assert.equal(status.editionTools, true);
  assert.equal(status.toolsSwitch, true); // capability, not the user's enabled preference
  assert.equal(status.editionManagement, true);
  assert.equal((await get(join(f.base, 'current.json'))).managerVersion, 1);
  assert.match(status.editionFolder, /^build-[a-zA-Z0-9]{6}$/);
  assert.equal(join(f.base, status.editionFolder, 'Claude 3P.app'), result.app);
  assert.equal(status.editionMatched, 10); assert.equal(status.traditionalMatched, 9); assert.equal(status.webChinese, false);
  assert.doesNotMatch(JSON.stringify(status) + await readFile(join(f.base, 'current.json'), 'utf8'), /private-placeholder|aa017378|测试用户/);
  assert.equal((await f.native('--verify-edition')).ok, true);
  assert.equal((await f.native('--open-edition')).ok, true);
  assert.equal((await f.probe()).editionRunning, true);
  f.state.running = exe(f.app);
  assert.equal((await f.probe()).officialRunning, true);
  assert.equal((await f.native('--open-edition')).ok, false);
  assert.deepEqual(f.state.opens, [result.app]);
  assert.deepEqual(await snapshot(), userState);
});

test('unverified identities, unsupported releases, missing installations and broken ASAR headers fail closed', async t => {
  const f = await setup(t);
  f.state.untrusted = true;
  assert.equal((await f.probe()).supported, false);
  await assert.rejects(f.native('--resources'), /签名/);
  await assert.rejects(f.build(), /签名/);
  f.state.untrusted = false;
  f.state.denied = true;
  await assert.rejects(f.build(), /安全评估/);
  f.state.denied = false;
  await rm(join(resources(f.app), main));
  f.props.ElectronAsarIntegrity['Resources/' + main].hash = await asar(resources(f.app), main, ['en-US']);
  await put(info(f.app), f.props);
  const incompatible = await f.probe();
  assert.equal(incompatible.installed, true); assert.equal(incompatible.supported, false);
  assert.match(incompatible.editionIssue, /语言资源结构/);
  await put(info(f.app), { ...f.props, ElectronAsarIntegrity: {} });
  await assert.rejects(f.build(), /ASAR/);
  await put(info(f.app), f.props);
  await writeFile(join(resources(f.app), web), Buffer.alloc(16, 255));
  await assert.rejects(f.build());
  await rename(f.app, f.app + '.moved');
  assert.equal((await f.probe()).installed, false); assert.equal(f.state.copies, 0);
  assert.deepEqual(f.state.opens, []);
});

test('macOS checks input layout, not a Windows release number, and never publishes across an update', async t => {
  const f = await setup(t);
  const props = { ...f.props, CFBundleShortVersionString: '20.1.0' };
  delete props.ElectronAsarIntegrity['Resources/' + web];
  await put(info(f.app), props);
  assert.equal((await f.probe()).supported, true);
  const result = await f.build();
  assert.equal(result.version, '20.1.0');
  assert.equal((await get(info(result.app))).ElectronAsarIntegrity['Resources/' + web].hash, result.hash);
  const record = join(f.base, 'current.json'), before = await readFile(record);
  await assert.rejects(f.build(async opts => {
    await put(info(f.app), { ...props, CFBundleShortVersionString: '20.1.1' });
    return f.transform(opts);
  }), /发生变化/);
  assert.deepEqual(await readFile(record), before);
  assert.equal((await f.probe()).editionReady, false);
  assert.equal((await f.native('--open-edition')).ok, false);
});

test('MDM, unknown enrollment, managed preferences, bootstrap, invalid profile and unreadable processes block builds', async t => {
  const f = await setup(t), normal = f.state.enrollment;
  for (const value of ['Enrolled via DEP: No\nMDM enrollment: Yes (User Approved)', 'unknown']) {
    f.state.enrollment = value;
    assert.equal((await f.probe()).managed, true);
    await assert.rejects(f.build(), /管理/);
  }
  f.state.enrollment = normal;
  const prefs = join(f.system, 'Library', 'Managed Preferences', 'sample');
  await mkdir(prefs, { recursive: true });
  const policy = join(prefs, official + '.plist');
  await writeFile(policy, 'managed');
  assert.equal((await f.probe()).managed, true);
  await rm(policy);
  await put(f.profile, { ...f.original, inferenceBootstrapUrl: 'unused' });
  await assert.rejects(f.build(), /管理/);
  await put(f.profile, f.original);
  f.state.psError = true;
  await assert.rejects(f.build(), /进程/);
  f.state.psError = false;
  await put(join(f.data, 'configLibrary', '_meta.json'), { appliedId: '../other' });
  assert.equal((await f.probe()).active, false);
  await assert.rejects(f.build(), /3P/);
  assert.equal(f.state.copies, 0); assert.deepEqual(f.state.opens, []);
});

test('publication is serialized; failed upgrades preserve the last build and clean only their own staging directory', async t => {
  const f = await setup(t), old = await f.build();
  const pointer = join(f.base, 'current.json'), previous = await readFile(pointer);
  const entries = await readdir(f.base);
  await assert.rejects(f.build(async opts => {
    await assert.rejects(f.build(), /正在/);
    await assert.rejects(f.launch('open'), /正在/);
    return { ...await f.transform(opts), hash: '0'.repeat(64) };
  }), /完整性/);
  f.state.signError = true;
  await assert.rejects(f.build(), /签名/);
  f.state.signError = false;
  await assert.rejects(f.build(async opts => {
    f.state.running = exe(old.app);
    return f.transform(opts);
  }), /退出/);
  assert.deepEqual(await readFile(pointer), previous);
  assert.deepEqual(await readdir(f.base), entries);
  await assert.rejects(f.build(), /退出/);
  f.state.running = '';
  const next = await f.build();
  assert.notEqual(old.app, next.app); await lstat(old.app);
  f.state.running = exe(old.app);
  const state = await f.probe();
  assert.equal(state.running, true); assert.equal(state.otherEditionRunning, true); assert.equal(state.editionRunning, false);
  await assert.rejects(f.launch('open'), /退出/);
  f.state.running = 'Claude';
  assert.equal((await f.probe()).otherEditionRunning, true);
  assert.deepEqual(f.state.opens, []);
});

test('production desktop builder is invoked and rejects a synthetic archive with no compatible interface', async t => {
  const f = await setup(t);
  await assert.rejects(f.buildWithDefault(), e => /desktop-tools\.mjs/.test(e.stack) && e.code !== 'ERR_MODULE_NOT_FOUND');
  assert.equal(f.state.signs, 0);
  assert.deepEqual(await readdir(f.base), []);
});

test('an unsupported desktop interface, incorrect main hash or resource/config change cannot replace a verified app', async t => {
  const f = await setup(t);
  await f.build();
  const pointer = join(f.base, 'current.json'), before = await readFile(pointer);
  for (const fault of ['desktopError', 'wrongHeader', 'noChange']) {
    f.state[fault] = true;
    await assert.rejects(f.build(), /unsupported interface|ASAR/);
    f.state[fault] = false;
  }
  assert.equal(f.state.signs, 1);
  await assert.rejects(f.build(async opts => {
    await writeFile(join(opts.output, unpacked), 'unexpected replacement');
    return f.transform(opts);
  }), /完整性/);
  await assert.rejects(f.build(async opts => {
    await writeFile(join(opts.output, 'extra'), 'unexpected addition');
    return f.transform(opts);
  }), /完整性/);
  assert.equal(f.state.signs, 1); // unexpected resources are rejected before signing
  const external = { ...f.original, computerUseEnabled: false };
  await assert.rejects(f.build(async opts => {
    await put(f.profile, external); // unrelated concurrent edit, same profile ID
    return f.transform(opts);
  }), /配置发生变化/);
  assert.deepEqual(await get(f.profile), external);
  assert.deepEqual(await readFile(pointer), before);
  assert.equal((await f.native('--verify-edition')).editionTools, true);
  await missing(join(f.base, switchName));
});

test('only an intact local-tools-v2 receipt and matching signed metadata advertise the switch', async t => {
  const f = await setup(t), { app } = await f.build();
  const pointer = join(f.base, 'current.json'), record = await get(pointer);
  assert.equal(record.desktopTools, 'local-tools-v2');
  await put(pointer, { ...record, desktopTools: 'unknown' });
  assert.equal((await f.probe()).toolsSwitch, false);
  await put(pointer, record);
  const local = await get(info(app));
  delete local.MagpieDesktopTools;
  await put(info(app), local);
  assert.equal((await f.probe()).editionTools, false);
  assert.equal((await f.native('--verify-edition')).ok, false);
  // An earlier language-only release can remain usable, never as a tool build.
  local.ElectronAsarIntegrity['Resources/' + main] = f.props.ElectronAsarIntegrity['Resources/' + main];
  await put(info(app), local);
  await writeFile(join(resources(app), main), await readFile(join(resources(f.app), main)));
  for (const key of ['desktopTools', 'mainHash', 'mainDigest', 'sourceMain', 'sourceWeb', 'iconDigest']) delete record[key];
  await put(pointer, record);
  const old = await f.native('--verify-edition');
  assert.equal(old.ok, true); assert.equal(old.editionTools, false); assert.equal(old.toolsSwitch, false);
  assert.equal(old.editionManagement, false);
});

test('signature, source revision, executable and payload mismatches block verification and opening', async t => {
  const f = await setup(t), { app } = await f.build();
  f.state.badLocal = true;
  assert.equal((await f.probe()).editionReady, false);
  f.state.badLocal = false;
  for (const path of [exe(f.app), exe(app), join(resources(app), main), join(resources(app), web),
    join(resources(app), unpacked), join(resources(app), 'Magpie3P.icns')]) {
    const original = await readFile(path), changed = Buffer.from(original);
    changed[changed.length - 1] ^= 1;
    await writeFile(path, changed);
    assert.equal((await f.native('--verify-edition')).ok, false);
    assert.equal((await f.native('--open-edition')).ok, false);
    await writeFile(path, original);
  }
  assert.equal((await f.native('--verify-edition')).ok, true);
  assert.deepEqual(f.state.opens, []);
});

async function asLegacy(f, built) {
  const current = join(f.base, 'current.json'), record = await get(current), props = await get(info(built.app));
  await rm(join(f.base, record.id + '.json'));
  for (const key of ['managerVersion', 'arch', 'inventory']) delete record[key];
  for (const key of ['MagpieManagerVersion', 'MagpieBuildID', 'MagpieBuildArch']) delete props[key];
  await put(info(built.app), props);
  await put(current, record);
  return record;
}

test('history returns opaque IDs and byte sizes, switches only the pointer and removes just the confirmed inactive build', async t => {
  const f = await setup(t), current = join(f.base, 'current.json');
  assert.deepEqual(await f.versions(), []);
  await missing(f.base);
  const old = await f.build(), first = await readFile(current);
  const next = await f.build(), second = await readFile(current);
  const [active, previous] = await f.versions();
  const files = await readdir(dirname(old.app), { recursive: true });
  let bytes = 0;
  for (const name of files) {
    const stat = await lstat(join(dirname(old.app), name));
    if (stat.isFile()) bytes += stat.size;
  }
  assert.deepEqual(previous, { id: previous.id, version, arch: 'arm64', created: previous.created, size: bytes,
    current: false, canRestore: true, canRemove: true, reason: '' });
  assert.ok(Number.isSafeInteger(previous.created) && previous.created > 1e12 && previous.created <= Date.now() + 1000);
  assert.match(previous.id, /^[a-zA-Z0-9_-]{1,100}$/);
  assert.notEqual(previous.id, active.id);
  assert.doesNotMatch(JSON.stringify([active, previous]), /build-|\.app|测试用户|[\\/]/);
  assert.ok(active.current && !active.canRestore && !active.canRemove && active.reason);
  for (const action of ['rollback', 'remove']) await assert.rejects(f.changeVersion(action, active.id), /当前/);
  assert.match(await f.changeVersion('rollback', previous.id), /回退/);
  assert.deepEqual(await readFile(current), first);
  assert.equal((await f.native('--verify-edition')).ok, true);
  await assert.rejects(f.changeVersion('remove', previous.id), /当前/);
  await f.changeVersion('rollback', active.id);
  assert.deepEqual(await readFile(current), second);
  assert.match(await f.changeVersion('remove', previous.id), /清理/);
  await missing(dirname(old.app));
  await missing(join(f.base, old.editionFolder + '.json'));
  assert.deepEqual(await f.versions(), [active]);
  await assert.rejects(f.changeVersion('remove', previous.id));
  assert.deepEqual(await readFile(current), second);
  await lstat(next.app);
  assert.equal(f.state.signs, 2); assert.equal(f.state.copies, 2);
  assert.deepEqual(f.state.opens, []);
  assert.deepEqual(await get(f.profile), f.original);
});

test('a verified 1.4 pointer is archived before an upgrade and cannot advertise 1.5 capabilities', async t => {
  const f = await setup(t, true), old = await f.build(), current = join(f.base, 'current.json');
  const record = await asLegacy(f, old);
  assert.equal((await f.probe()).editionManagement, false);
  await put(current, { ...record, managerVersion: 1, arch: 'x64' });
  assert.equal((await f.probe()).editionManagement, false);
  await put(current, record);
  await f.build(async opts => {
    const saved = await get(join(f.base, record.id + '.json'));
    assert.equal(saved.arch, 'x64'); assert.equal(saved.managerVersion, undefined);
    assert.deepEqual(await get(current), record);
    return f.transform(opts);
  });
  const [latest, previous] = await f.versions();
  assert.ok(previous.canRestore && previous.canRemove);
  await f.changeVersion('rollback', previous.id);
  const status = await f.probe();
  assert.ok(status.editionReady && status.editionTools && !status.editionManagement);
  await f.changeVersion('rollback', latest.id);
  assert.equal((await f.probe()).editionManagement, true);
});

test('missing or unverifiable legacy receipts stay read-only and cannot be reconstructed from a filename', async t => {
  const f = await setup(t), old = await f.build();
  await asLegacy(f, old);
  f.state.badArch = true;
  await f.build();
  const [, legacy] = await f.versions();
  assert.ok(!legacy.canRestore && !legacy.canRemove && legacy.size > 0);
  assert.equal(legacy.version, version); assert.match(legacy.reason, /收据/);
  for (const action of ['remove', 'rollback']) await assert.rejects(f.changeVersion(action, legacy.id), /收据/);
  await lstat(old.app);
  const last = await f.build();
  await asLegacy(f, last);
  await writeFile(join(resources(last.app), unpacked), 'custom data');
  f.state.badArch = false;
  await f.build();
  await missing(join(f.base, last.editionFolder + '.json'));
  assert.equal(await readFile(join(resources(last.app), unpacked), 'utf8'), 'custom data');
});

test('rollback rechecks architecture, source, local signature, process state, managed profile and the shared lock', async t => {
  const f = await setup(t), old = await f.build();
  await f.build();
  const current = join(f.base, 'current.json'), before = await readFile(current), [, { id }] = await f.versions();
  const other = f.asArch('x64');
  assert.equal((await other.versions())[1].canRestore, false);
  await assert.rejects(other.changeVersion('rollback', id));
  for (const key of ['denied', 'untrusted', 'badLocal', 'psError']) {
    f.state[key] = true;
    assert.equal((await f.versions())[1].canRestore, false);
    await assert.rejects(f.changeVersion('rollback', id));
    if (key === 'psError' || key === 'badLocal') await assert.rejects(f.changeVersion('remove', id));
    f.state[key] = false;
  }
  const enrollment = f.state.enrollment;
  f.state.enrollment = 'unknown';
  await assert.rejects(f.changeVersion('rollback', id), /管理/);
  f.state.enrollment = enrollment;
  f.state.running = exe(old.app);
  const [, running] = await f.versions();
  assert.ok(!running.canRemove && !running.canRestore);
  for (const action of ['rollback', 'remove']) await assert.rejects(f.changeVersion(action, id), /退出/);
  f.state.running = '';
  await assert.rejects(f.build(async () => {
    for (const action of ['rollback', 'remove']) await assert.rejects(f.changeVersion(action, id), /正在/);
    throw Error('abort');
  }), /abort/);
  await writeFile(exe(f.app), 'new signed source');
  const [, stale] = await f.versions();
  assert.equal(stale.canRestore, false); assert.equal(stale.canRemove, true);
  await assert.rejects(f.changeVersion('rollback', id), /完整性/);
  assert.deepEqual(await readFile(current), before);
  await f.changeVersion('remove', id);
  await missing(dirname(old.app));
  assert.deepEqual(f.state.opens, []);
});

test('IDs cannot be paths, nor authorize a different receipt, an unrelated directory, a hard link or user files', async t => {
  const f = await setup(t), old = await f.build(), folder = dirname(old.app);
  await f.build();
  const [, { id }] = await f.versions(), current = join(f.base, 'current.json'), before = await readFile(current);
  for (const value of [folder, old.editionFolder, '../other', '..\\other', 'a'.repeat(101), id + '/.', [id], null]) {
    await assert.rejects(f.changeVersion('remove', value), /标识/);
  }
  await assert.rejects(f.changeVersion('delete', id));
  const history = join(f.base, old.editionFolder + '.json'), saved = await get(history);
  await put(history, { ...saved, id: '../other' });
  await assert.rejects(f.changeVersion('remove', id));
  assert.equal((await f.versions())[1].canRemove, false);
  await put(history, saved);
  const extra = join(folder, 'notes.txt');
  await writeFile(extra, 'user note');
  for (const action of ['rollback', 'remove']) await assert.rejects(f.changeVersion(action, id));
  assert.equal(await readFile(extra, 'utf8'), 'user note');
  await rm(extra);
  const linkPath = join(resources(old.app), 'profile');
  await symlink(f.data, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await f.versions())[1].canRemove, false);
  await assert.rejects(f.changeVersion('remove', id));
  await rm(linkPath, { recursive: true });
  await link(f.profile, linkPath);
  await assert.rejects(f.changeVersion('remove', id));
  await rm(linkPath);
  await mkdir(join(resources(old.app), 'User Data'));
  await writeFile(join(resources(old.app), 'User Data', 'notes'), 'private');
  await assert.rejects(f.changeVersion('remove', id));
  assert.equal((await f.versions())[1].canRemove, false);
  await rename(folder, folder + '-other');
  await symlink(f.data, folder, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.changeVersion('remove', id));
  assert.equal((await f.versions()).length, 1);
  assert.deepEqual(await readFile(current), before);
  assert.deepEqual(await get(f.profile), f.original);
});

test('corrupt pointers, disallowed receipt fields, changed archives and a swapped directory cannot grant removal', async t => {
  const f = await setup(t), old = await f.build(), next = await f.build();
  const current = join(f.base, 'current.json'), before = await get(current), folder = dirname(old.app);
  const [, { id }] = await f.versions();
  await put(current, { ...before, id: 'build-xxxxxx' });
  assert.ok((await f.versions()).every(row => !row.canRemove));
  await assert.rejects(f.changeVersion('remove', id));
  await put(current, { ...before, private: 'unknown field' });
  await assert.rejects(f.changeVersion('remove', id));
  await put(current, before);
  const archive = join(resources(old.app), main), bytes = await readFile(archive);
  bytes[bytes.length - 1] ^= 1;
  await writeFile(archive, bytes);
  for (const action of ['rollback', 'remove']) await assert.rejects(f.changeVersion(action, id));
  const backup = folder + '-backup';
  await rename(folder, backup);
  await cp(backup, folder, { recursive: true });
  for (const action of ['rollback', 'remove']) await assert.rejects(f.changeVersion(action, id), /变化/);
  assert.ok((await f.versions()).every(row => !row.canRestore && !row.canRemove));
  await lstat(next.app); await lstat(old.app);
  assert.deepEqual(await get(current), before);
});

test('a late process, pointer change, added file or changed profile aborts the operation under the lock', async t => {
  const f = await setup(t), old = await f.build();
  await f.build();
  const [, { id }] = await f.versions(), current = join(f.base, 'current.json'), before = await readFile(current);
  let checks = 0;
  f.state.onRun = program => { if (program === '/bin/ps' && ++checks === 3) f.state.running = exe(old.app); };
  await assert.rejects(f.changeVersion('remove', id), /退出/);
  await lstat(old.app); f.state.running = '';
  f.state.onRun = async (program, args) => {
    if (program === '/usr/bin/codesign' && args.at(-1) === old.app) await put(f.profile, { ...f.original, changed: true });
  };
  await assert.rejects(f.changeVersion('rollback', id), /变化/);
  assert.deepEqual(await readFile(current), before);
  f.state.onRun = async (program, args) => {
    if (program === '/usr/bin/codesign' && args.at(-1) === old.app) await put(current, await get(join(f.base, old.editionFolder + '.json')));
  };
  await assert.rejects(f.changeVersion('remove', id), /变化/);
  assert.equal((await get(current)).id, old.editionFolder);
  await writeFile(current, before);
  f.state.onRun = async (program, args) => {
    if (program === '/usr/bin/codesign' && args.at(-1) === old.app) await writeFile(join(dirname(old.app), 'notes'), 'user');
  };
  await assert.rejects(f.changeVersion('remove', id));
  assert.equal(await readFile(join(dirname(old.app), 'notes'), 'utf8'), 'user');
  await lstat(old.app);
  assert.equal((await readdir(f.base)).some(n => n === '.busy' || n.startsWith('.remove-')), false);
});

test('rejects linked archives, redirected data and unsafe release identifiers', async t => {
  const f = await setup(t);
  await assert.rejects(f.build(async opts => {
    const stats = await f.transform(opts);
    await link(join(opts.output, web), join(opts.output, 'second'));
    return stats;
  }));
  assert.equal(f.state.signs, 0);
  await f.build();
  const pointer = join(f.base, 'current.json');
  await put(pointer, { ...await get(pointer), id: '../other' });
  assert.equal((await f.native('--verify-edition')).ok, false);
  await assert.rejects(f.build());
  await rename(f.data, f.data + '.old');
  await symlink(f.data + '.old', f.data, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await f.probe()).active, false);
  await assert.rejects(f.launch('data'));
  assert.deepEqual(f.state.opens, []);
});
