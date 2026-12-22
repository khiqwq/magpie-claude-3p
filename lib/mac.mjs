// Local macOS edition. Rebuild both ASARs in a private copy only. Never edit
// the installed app, Electron fuses, user settings, quarantine or system policy.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as same, promisify } from 'node:util';

const officialId = 'com.anthropic.claudefordesktop', localId = 'local.magpie.claude3p';
const developer = `anchor apple generic and identifier "${officialId}" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "Q6L2SF6YDW"`;
const appName = 'Claude 3P.app', iconName = 'Magpie3P.icns';
const webFile = 'ion-dist.asar', mainFile = 'app.asar', toolsTag = 'local-tools-v2';
const switchName = '.mp-desktop-tools.json';
const exitFirst = '请先用 ⌘Q 完全退出原版及其他版本的 Claude，再重试。不会自动结束会话。';
const mismatch = '本地版与官方安装不匹配或完整性校验失败，请重新构建。';
const invalid = '不支持此应用包、目录或文件结构。';
const stale = '构建或收据已变化，请刷新后重试。';
const readOnly = '缺少可信构建收据，仅可查看。';
const busy = '本地版正在构建或切换，请稍后重试。';
const buildName = /^build-[a-zA-Z0-9]{6}$/;
const hex = /^[a-f0-9]{64}$/;
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = s => [s.dev, s.ino, s.birthtimeMs];
const stamp = s => [identity(s), s.mode, s.size, s.nlink, s.mtimeMs, s.ctimeMs];
const receiptFields = new Set(['kind', 'id', 'version', 'source', 'binary', 'webDigest', 'matched', 'total',
  'traditional', 'dynamic', 'hash', 'sourceMain', 'sourceWeb', 'desktopTools', 'mainHash', 'mainDigest',
  'iconDigest', 'arch', 'managerVersion', 'inventory']);
const dataPath = home => join(home, 'Library', 'Application Support', 'Claude-3p');
export const macDataRoot = () => dataPath(userInfo().homedir);

class MacError extends Error {}
function check(value, message = invalid) { if (!value) throw new MacError(message); }
const reason = (e, fallback) => e instanceof MacError ? e.message : fallback;
const execute = promisify(execFile);
async function command(program, args) {
  const { homedir: HOME, username: USER } = userInfo();
  const { stdout } = await execute(program, args, {
    cwd: '/', timeout: 180000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
    env: { HOME, USER, LOGNAME: USER, TMPDIR: process.env.TMPDIR,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', LC_MESSAGES: 'C' }
  });
  return stdout;
}
async function exists(path) {
  try { await lstat(path); return true; }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}
async function directory(path, create = false) {
  if (create && !await exists(path)) await mkdir(path, { mode: 0o700 });
  const stat = await lstat(path);
  check(stat.isDirectory()); // lstat: never descend through a link at a write boundary
  return stat;
}
async function file(path, limit = Infinity) {
  const stat = await lstat(path);
  check(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
  return stat;
}
async function json(path, limit = 4194304) {
  await file(path, limit);
  const obj = JSON.parse((await readFile(path, 'utf8')).replace(/^﻿/, ''));
  check(obj && typeof obj === 'object' && !Array.isArray(obj));
  return obj;
}
async function digest(path, limit) {
  const { size } = await file(path, limit);
  const hash = createHash('sha256');
  if (size <= 1024 * 1024) hash.update(await readFile(path));
  else for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

// The resource seal verifies the signed result. Also compare the rest of the
// tree with the official input so a stray addition can't become trusted merely
// by being included in a new signature. Framework links must stay relative.
const changed = new Set(['Contents/Info.plist', 'Contents/MacOS/Claude', 'Contents/_CodeSignature/CodeResources',
  ...[mainFile, webFile, iconName].map(name => 'Contents/Resources/' + name)]);
async function compareBundle(source, local, dir = '') {
  const names = async root => (await readdir(join(root, dir))).map(n => dir ? dir + '/' + n : n)
    .filter(name => !changed.has(name)).sort();
  const paths = await names(source);
  check(JSON.stringify(paths) === JSON.stringify(await names(local)), mismatch);
  for (const name of paths) {
    const left = join(source, name), right = join(local, name);
    const a = await lstat(left), b = await lstat(right);
    check((a.mode & 0o111) === (b.mode & 0o111), mismatch);
    if (a.isDirectory()) {
      check(b.isDirectory(), mismatch);
      await compareBundle(source, local, name);
    } else if (a.isSymbolicLink()) {
      const dest = await readlink(left);
      const rel = relative(source, resolve(source, dir, dest));
      check(b.isSymbolicLink() && !isAbsolute(dest) && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep) &&
        dest === await readlink(right), mismatch);
    } else {
      check(a.isFile() && b.isFile() && a.size === b.size && await digest(left) === await digest(right), mismatch);
    }
  }
}

// The receipt binds one private build directory to its complete, immutable
// inventory. Include inode and change time, even for empty directories and
// signature-exempt files. Moving the outer directory changes only its ctime.
async function inventory(dir) {
  const root = await directory(dir), app = join(dir, appName), entries = [];
  check(same(await readdir(dir), [appName]) && (await directory(app)).dev === root.dev,
    '构建目录含额外文件或异常链接，仅可查看。');
  const canonical = await realpath(app);
  let size = 0;
  async function walk(name) {
    const path = join(dir, name), stat = await lstat(path);
    check(stat.dev === root.dev);
    let dest;
    if (stat.isDirectory()) {
      for (const child of (await readdir(path)).sort()) await walk(join(name, child));
      check(same(stamp(await directory(path)), stamp(stat)), stale);
    } else {
      check(stat.nlink === 1);
      if (stat.isSymbolicLink()) {
        dest = await readlink(path);
        const rel = relative(canonical, await realpath(path));
        check(!isAbsolute(dest) && rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
      } else check(stat.isFile());
      size += stat.size;
    }
    entries.push({ name, stat: stamp(stat), dest, directory: stat.isDirectory() });
  }
  await walk(appName);
  check(same(stamp(await directory(dir)), stamp(root)), stale);
  return { size, entries, hash: fingerprint([identity(root), entries]) };
}

// Load the build dependency only on explicit builds, never from --probe.
async function desktopArchive(input, output) {
  const { buildDesktopArchive, toolsVersion } = await import('./desktop-tools.mjs');
  check(toolsVersion === toolsTag, '桌面工具接口版本不匹配，请更新插件。');
  return buildDesktopArchive(input, output);
}

// Electron hashes the JSON bytes in the header pickle, not the entire archive.
async function archive(path) {
  const { size } = await file(path);
  const fd = await open(path, 'r');
  try {
    const prefix = Buffer.alloc(16);
    check((await fd.read(prefix)).bytesRead === 16 && prefix.readUInt32LE(0) === 4);
    const len = prefix.readUInt32LE(12), h = prefix.readUInt32LE(4);
    check(len >= 2 && len <= 16000000 && h === 8 + Math.ceil(len / 4) * 4 &&
      prefix.readUInt32LE(8) === h - 4 && 8 + h <= size);
    const header = Buffer.alloc(len);
    check((await fd.read(header)).bytesRead === len);
    const files = JSON.parse(header.toString('utf8')).files;
    check(files && typeof files === 'object');
    const shell = basename(path) === mainFile;
    const i18n = (shell ? files.resources?.files : files)?.i18n?.files;
    function packed(entry) {
      return !!entry && !entry.link && !entry.unpacked && /^\d+$/.test(entry.offset) &&
        Number.isSafeInteger(entry.size) && entry.size > 0 && Number(entry.offset) + entry.size <= size - 8 - h;
    }
    const chinese = packed(i18n?.['zh-Hans.json']), traditional = packed(i18n?.['zh-Hant.json']);
    const layout = packed(i18n?.['en-US.json']) && (shell ? chinese && traditional :
      packed(files['index.html']) && packed(files['frame-shell.html']) &&
      packed(i18n.dynamic?.files?.['en-US.json']) && packed(i18n['frame-shell']?.files?.['fr-FR.json']));
    return { hash: createHash('sha256').update(header).digest('hex'), chinese, traditional, layout };
  } finally { await fd.close(); }
}
function validateStats({ matched, total, traditional, dynamic, hash }) {
  check([matched, total, traditional, dynamic].every(n => Number.isSafeInteger(n) && n >= 0) &&
    matched > 0 && matched <= total && traditional <= total && /^[a-f0-9]{64}$/.test(hash), mismatch);
  return { matched, total, traditional, dynamic, hash };
}

// All native commands and system paths are injected here so tests can use a
// synthetic filesystem and no macOS programs. The public entry points below
// only ever select the current local user and the two standard install paths.
export function createMacAdapter({ user: { homedir: home, username, uid }, arch, system, run, transformDesktop = desktopArchive }) {
  const applications = join(home, 'Applications'), base = join(applications, 'Magpie Claude 3P');
  const current = join(base, 'current.json'), data = dataPath(home);
  const candidates = [join(system, 'Applications', 'Claude.app'), join(applications, 'Claude.app')];
  const appFor = id => join(base, id, appName);
  const historyFile = id => join(base, id + '.json');
  const lock = join(base, '.busy');
  const plist = (args, path) => run('/usr/bin/plutil', [...args, '--', path]);
  const launchServices = (...args) => run('/usr/bin/open', args).catch(() => {
    throw new MacError('macOS 未能打开，请检查系统或组织策略；不要关闭安全保护。');
  });

  async function managed() {
    try {
      check(username && !/[\\/]/.test(username) && username !== '..');
      const library = join(system, 'Library'), prefs = join(library, 'Managed Preferences');
      for (const folder of [prefs, join(prefs, username), join(home, 'Library', 'Managed Preferences')]) {
        for (const domain of [officialId, 'com.anthropic.claudecode']) {
          if (await exists(join(folder, domain + '.plist'))) return true;
        }
      }
      if (await exists(join(library, 'Preferences', officialId + '.plist')) ||
          await exists(join(library, 'Application Support', 'ClaudeCode', 'managed-settings.json'))) return true;
      const status = await run('/usr/bin/profiles', ['status', '-type', 'enrollment']);
      return !/^Enrolled via DEP:\s*No\s*$/m.test(status) || !/^MDM enrollment:\s*No\s*$/m.test(status);
    } catch { return true; } // Unknown enrollment is not permission to build a separate app.
  }
  async function profile() {
    const state = { managed: await managed(), active: false };
    try {
      const lib = join(data, 'configLibrary');
      for (const dir of [join(home, 'Library'), join(home, 'Library', 'Application Support'), data, lib]) await directory(dir);
      const settings = await json(join(data, 'claude_desktop_config.json'));
      const meta = await json(join(lib, '_meta.json')), id = meta.appliedId;
      check(['3p', 'custom-3p'].includes(settings.deploymentMode) && typeof id === 'string' &&
        /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id));
      const config = await json(join(lib, id + '.json'));
      if ([settings, meta, config].some(doc => Object.keys(doc).some(k => /^(?:bootstrap|inferenceBootstrap|adminConsole|managedOverlay)/i.test(k))) ||
          (config.source && (config.source.type !== 'local' || config.source.remote))) state.managed = true;
      check(typeof config.inferenceProvider === 'string' && config.inferenceProvider.trim() && !config.selfHostedUrl);
      return { ...state, active: true, id };
    } catch { return state; }
  }
  async function processes(app) {
    let text;
    try { text = await run('/bin/ps', ['-ww', '-x', '-U', String(uid), '-o', 'comm=']); }
    catch { throw new MacError('无法确认 Claude 进程状态，已停止操作。'); }
    check(text.trim(), '无法确认 Claude 进程状态。');
    let officialRunning = false, editionRunning = false, otherEditionRunning = false;
    for (const line of text.split('\n')) {
      const path = line.trim().normalize().replaceAll('\\', '/');
      const inside = bundle => path.startsWith(bundle.normalize().replaceAll('\\', '/') + '/Contents/');
      if (candidates.some(inside)) officialRunning = true;
      else if (app && inside(app)) editionRunning = true;
      else if (/(?:^|\/)Claude(?:[ -]3P[^/]*)?\.app\/Contents\/|(?:^|\/)Claude(?:[ -]3P(?:-Desktop)?)?(?: Helper[^/]*)?$/.test(path)) otherEditionRunning = true;
    }
    return { officialRunning, editionRunning, otherEditionRunning, running: officialRunning || editionRunning || otherEditionRunning };
  }
  async function bundleFiles(app) {
    const contents = join(app, 'Contents'), resources = join(contents, 'Resources');
    const info = join(contents, 'Info.plist'), exe = join(contents, 'MacOS', 'Claude');
    for (const dir of [app, contents, resources, join(contents, 'MacOS'), join(contents, '_CodeSignature')]) await directory(dir);
    await file(info, 4194304); await file(exe); await file(join(contents, '_CodeSignature', 'CodeResources'));
    return { resources, info, exe };
  }
  async function bundle(app, official) {
    const { resources, info, exe } = await bundleFiles(app);
    const id = official ? officialId : localId;
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures',
        '-R=' + (official ? developer : `identifier "${id}"`), app]);
    } catch { throw new MacError(official ? 'Claude.app 未通过 Anthropic 开发者签名校验。' : mismatch); }
    const props = JSON.parse(await plist(['-convert', 'json', '-o', '-'], info));
    const version = props.CFBundleShortVersionString;
    check(props.CFBundleIdentifier === id && props.CFBundleExecutable === 'Claude' &&
      typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version));
    return { app, resources, info, props, version, binary: await digest(exe) };
  }
  async function original() {
    for (const path of candidates) {
      if (await exists(path)) return bundle(path, true);
    }
    throw new MacError('未在「应用程序」中找到签名有效的官方 Claude.app。');
  }
  async function inspect(b) {
    const main = await archive(join(b.resources, mainFile)), web = await archive(join(b.resources, webFile));
    const table = b.props.ElectronAsarIntegrity;
    for (const [name, header] of [[mainFile, main], [webFile, web]]) {
      const key = 'Resources/' + name;
      // An extra web archive may only be covered by the original resource seal.
      // Always require both Electron header hashes on the newly signed copy.
      if (name === webFile && b.props.CFBundleIdentifier === officialId && !Object.hasOwn(table, key)) continue;
      const integrity = table?.[key];
      check(integrity?.algorithm === 'SHA256' && integrity.hash === header.hash, '此版本的 Electron ASAR 完整性信息不匹配。');
    }
    return { ...b, main, web };
  }
  function compatible(b) {
    // macOS has its own release sequence. This is an input layout preflight;
    // both transforms must separately recognize the installed interfaces.
    check(['arm64', 'x64'].includes(arch) && b.main.layout && b.web.layout,
      `macOS ${b.version} 的架构或语言资源结构不受支持，请等待适配。`);
    check(!b.web.chinese && !b.web.traditional, '官方 3P 包已包含中文，请使用原版。');
    return b;
  }
  async function source() { return compatible(await inspect(await original())); }
  const sameRelease = (a, b) => a.version === b.version && a.binary === b.binary;
  async function approvedSource() {
    const src = await source();
    try { await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', src.app]); }
    catch { throw new MacError('官方安装未通过 macOS 安全评估，不能构建或启动本地版。'); }
    return src;
  }

  async function privateBase(create) {
    await directory(applications, create);
    const stat = await directory(base, create);
    if (process.platform !== 'win32') check(stat.uid === uid && !(stat.mode & 0o077), '本地版目录必须仅限当前用户访问。');
  }
  async function receipt(path = current) {
    if (!await exists(base)) return;
    await privateBase(false);
    if (!await exists(path)) return;
    const stat = await file(path, 8192);
    if (process.platform !== 'win32') check(stat.uid === uid && !(stat.mode & 0o077), mismatch);
    const text = await readFile(path, 'utf8'), record = JSON.parse(text);
    check(record?.kind === localId && typeof record.id === 'string' && buildName.test(record.id) &&
      Object.keys(record).every(key => receiptFields.has(key)) &&
      (path === current || (path === historyFile(record.id) && text === JSON.stringify(record))) &&
      same(stamp(stat), stamp(await file(path, 8192))), mismatch);
    return record;
  }
  async function verifyLocal(record, full) {
    const stats = validateStats(record);
    await directory(join(base, record.id));
    const local = await inspect(await bundle(appFor(record.id), false));
    check(local.version === record.version && local.binary === record.binary && local.props.CFBundleIconFile === iconName &&
      local.main.layout && local.web.layout && local.web.hash === stats.hash && local.web.chinese && hex.test(record.webDigest) &&
      (!stats.traditional || local.web.traditional), mismatch);
    const tools = record.desktopTools === toolsTag && local.props.MagpieDesktopTools === toolsTag;
    if (tools) {
      check(record.mainHash === local.main.hash && record.mainHash !== record.sourceMain &&
        hex.test(record.mainDigest) && hex.test(record.iconDigest) &&
        resolve(local.resources, '../../../..', switchName) === join(base, switchName), mismatch);
    } else {
      check(record.desktopTools === undefined && local.props.MagpieDesktopTools === undefined && record.mainHash === undefined, mismatch);
    }
    if (full) {
      check(await digest(join(local.resources, webFile)) === record.webDigest, mismatch);
      if (tools) check(await digest(join(local.resources, mainFile)) === record.mainDigest &&
        await digest(join(local.resources, iconName)) === record.iconDigest, mismatch);
    }
    const editionManagement = tools && record.managerVersion === 1 && record.arch === arch &&
      local.props.MagpieManagerVersion === 1 && local.props.MagpieBuildID === record.id && local.props.MagpieBuildArch === arch;
    return { local, status: { ...stats, editionFolder: record.id, editionTools: tools, toolsSwitch: tools, editionManagement } };
  }
  async function verify(src, record, full, verified) {
    check(record && record.version === src.version && record.source === src.binary &&
      (record.arch === undefined || record.arch === arch), mismatch);
    const { local, status } = verified ?? await verifyLocal(record, full);
    if (status.editionTools) {
      check(record.sourceMain === src.main.hash && record.sourceWeb === src.web.hash, mismatch);
    } else {
      // Older language-only copies must still match the original main archive.
      check(local.main.hash === src.main.hash, mismatch);
      if (full) check(await digest(join(local.resources, mainFile)) === await digest(join(src.resources, mainFile)), mismatch);
    }
    if (full) await compareBundle(src.app, local.app);
    return status;
  }
  async function probe() {
    const { managed, active } = await profile();
    const status = { platform: 'darwin', win11: false, arch, managed, active, installed: false, supported: false,
      version: null, chinese: false, webChinese: null, webTraditional: null, hints: false,
      editionReady: false, editionTools: false, toolsSwitch: false, editionManagement: false, editionMatched: 0, traditionalMatched: 0 };
    let record;
    try { record = await receipt(); } catch { status.editionIssue = mismatch; }
    Object.assign(status, await processes(record && appFor(record.id)));
    try {
      const b = await original();
      status.installed = true; status.version = b.version;
      const src = await inspect(b);
      status.chinese = src.main.chinese; status.webChinese = src.web.chinese; status.webTraditional = src.web.traditional;
      compatible(src); status.supported = true;
      if (record) {
        const { matched, traditional, editionFolder, editionTools, toolsSwitch, editionManagement } = await verify(src, record, false);
        Object.assign(status, { editionReady: true, editionMatched: matched, traditionalMatched: traditional,
          editionFolder, editionTools, toolsSwitch, editionManagement });
      }
    } catch (e) { status.editionIssue = reason(e, '此版本的应用结构不受支持，请检查安装或等待适配。'); }
    return status;
  }

  // Serialize build/publication and launching, including the interval
  // between Launch Services accepting a request and the process appearing.
  async function exclusive(fn, create = true) {
    await privateBase(create);
    try { await mkdir(lock, { mode: 0o700 }); }
    catch { throw new MacError(busy); }
    const key = identity(await directory(lock));
    async function locked() {
      await privateBase(false);
      check(same(key, identity(await directory(lock))), stale);
    }
    try { return await fn(locked); } finally { await locked(); await rmdir(lock); }
  }
  async function eligible(app) {
    const p = await profile();
    check(!p.managed, '检测到管理策略或无法确认设备管理状态，请使用官方原版。');
    check(p.active, '请先在官方原版启用本机非受管 3P 配置。');
    // Compare in memory only. Never publish profile identifiers or config digests.
    const lib = join(data, 'configLibrary'), prefs = join(data, 'config.json'), tools = join(base, switchName);
    const files = [join(data, 'claude_desktop_config.json'), join(lib, '_meta.json'), join(lib, p.id + '.json')];
    const snapshot = await Promise.all(files.map(path => digest(path, 4194304)));
    snapshot.push(await exists(prefs) ? await digest(prefs, 4194304) : '-');
    if (await exists(tools)) {
      check(typeof (await json(tools, 100)).enabled === 'boolean', '本地功能开关文件异常，未改动。');
      snapshot.push(await digest(tools, 100));
    }
    const ps = await processes(app);
    check(!ps.officialRunning && !ps.otherEditionRunning && (app || !ps.editionRunning), exitFirst);
    return snapshot.join(':');
  }
  // History lives beside the builds. Never infer ownership from a folder name,
  // an ad hoc signature or a receipt supplied inside an app directory.
  const inventorySeal = ({ inventory: ignored, ...record }, tree) => fingerprint([record, tree.hash]);
  function validHistory(record, tree) {
    check(record && ['arm64', 'x64'].includes(record.arch) && hex.test(record.source) &&
      (record.managerVersion === undefined || record.managerVersion === 1) &&
      record.inventory === inventorySeal(record, tree), readOnly);
  }
  async function pointer() {
    const record = await receipt();
    return { record, key: record ? fingerprint([record, stamp(await file(current, 8192))]) : null };
  }
  async function unchanged(before, locked) {
    await locked();
    check((await pointer()).key === before.key, stale);
  }
  async function saveHistory(record) {
    await writeFile(historyFile(record.id), JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  }
  async function preserve(before, src, locked) {
    const record = before.record;
    if (!record || await exists(historyFile(record.id))) return;
    // Only the still-current pointer can establish provenance for a 1.4 build.
    // A changed official install or an unverifiable copy leaves it read-only.
    let archived;
    try {
      const dir = join(base, record.id), tree = await inventory(dir);
      const status = await verify(src, record, true);
      if (record.managerVersion !== undefined || record.inventory !== undefined) {
        check(status.editionManagement);
        validHistory(record, tree);
        archived = record;
      } else {
        if (!record.arch) await run('/usr/bin/lipo', ['-verify_arch', arch === 'x64' ? 'x86_64' : arch,
          join(appFor(record.id), 'Contents', 'MacOS', 'Claude')]);
        await file(join(appFor(record.id), 'Contents', 'Resources', iconName), 16777216);
        archived = { ...record, arch };
        archived.inventory = inventorySeal(archived, tree);
      }
      check((await inventory(dir)).hash === tree.hash, stale);
    } catch { return; }
    await unchanged(before, locked);
    await saveHistory(archived);
  }
  async function publish(record, before, locked) {
    const next = join(lock, 'next.json'), text = JSON.stringify(record);
    await locked();
    const fd = await open(next, 'wx', 0o600);
    const key = identity(await fd.stat());
    try {
      try { await fd.writeFile(text); } finally { await fd.close(); }
      check(same(await receipt(historyFile(record.id)), record), stale);
      await unchanged(before, locked);
      check(same(identity(await file(next, 8192)), key) && await readFile(next, 'utf8') === text, stale);
      await rename(next, current);
    } catch (e) {
      await locked();
      if (same(identity(await file(next, 8192)), key)) await unlink(next);
      throw e;
    }
  }
  async function candidatesForHistory() {
    const builds = [];
    for (const name of await readdir(base)) {
      if (!buildName.test(name)) continue;
      const dir = join(base, name);
      try {
        const stat = await directory(dir);
        await directory(appFor(name));
        const record = await receipt(historyFile(name)).catch(() => undefined);
        const id = fingerprint([name, identity(stat), record]);
        builds.push({ id, name, dir, record, stat });
      } catch { /* A link, incomplete copy or unrelated folder isn't a build. */ }
    }
    return builds;
  }
  async function inactive(item, before) {
    check(before?.record, '无法确认当前构建，仅可查看。');
    const active = before.record.id;
    check(active.toLowerCase() !== item.name.toLowerCase() &&
      !same(identity(await directory(join(base, active))), identity(item.stat)), '当前使用的构建，不能操作。');
    if (before.record.inventory) check(same(await receipt(historyFile(active)), before.record), '当前构建收据不一致，仅可查看。');
  }
  async function validateBuild(item, tree, full) {
    const { record, stat } = item;
    validHistory(record, tree);
    if (process.platform !== 'win32') check(stat.uid === uid && !(stat.mode & 0o077), readOnly);
    const verified = await verifyLocal(record, full);
    const { props } = verified.local;
    if (record.managerVersion === 1) check(verified.status.editionTools && props.MagpieManagerVersion === 1 &&
      props.MagpieBuildID === item.name && props.MagpieBuildArch === record.arch, mismatch);
    return verified;
  }
  async function versions() {
    if (!await exists(base)) return [];
    return exclusive(async () => {
      const before = await pointer().catch(() => null);
      const rows = [];
      let blocked, src, issue;
      try { check(!(await processes()).running, exitFirst); }
      catch (e) { blocked = reason(e, '无法确认进程状态。'); }
      try { await eligible(); src = await approvedSource(); }
      catch (e) { issue = reason(e, mismatch); }
      for (const item of await candidatesForHistory()) {
        const { id, name, dir, stat, record } = item;
        const row = { id, version: '', arch: '', created: Math.trunc(stat.birthtimeMs || stat.mtimeMs), size: 0,
          current: before?.record?.id.toLowerCase() === name.toLowerCase(), canRestore: false, canRemove: false, reason: '' };
        try {
          const tree = await inventory(dir);
          row.size = tree.size;
          if (!record) {
            row.version = (await bundle(appFor(name), false)).version;
            throw new MacError(readOnly);
          }
          const verified = await validateBuild(item, tree, false);
          row.version = verified.local.version;
          row.arch = record.arch;
          await inactive(item, before);
          check(!blocked, blocked);
          row.canRemove = true;
          check(src, issue);
          check(record.arch === arch, '构建架构与当前环境不匹配。');
          await verify(src, record, false, verified);
          row.canRestore = true;
        } catch (e) { row.reason = reason(e, readOnly); }
        rows.push(row);
      }
      return rows.sort((a, b) => b.current - a.current || b.created - a.created);
    }, false);
  }
  async function rollback(item, before, locked) {
    const snapshot = await eligible(), src = await approvedSource();
    const verified = await validateBuild(item, await inventory(item.dir), true);
    await verify(src, item.record, true, verified);
    await preserve(before, src, locked);
    const latest = await approvedSource();
    check(sameRelease(latest, src) && latest.main.hash === src.main.hash && latest.web.hash === src.web.hash &&
      await eligible() === snapshot, '回退期间原版或配置发生变化，请重试。');
    validHistory(item.record, await inventory(item.dir));
    await publish(item.record, before, locked);
    return '已回退到所选构建。';
  }
  async function removeBuild(item, before, locked) {
    const { dir, name, record } = item;
    const checkState = async () => {
      check(!(await processes()).running, exitFirst);
      await unchanged(before, locked);
      check(same(await receipt(historyFile(name)), record), stale);
    };
    await checkState();
    await validateBuild(item, await inventory(dir), true);
    await checkState();
    // Take the verified directory out of circulation before the last check.
    // Remove only exact members, bottom-up. Never recursively delete a build.
    const holding = await mkdtemp(join(base, '.remove-')), moved = join(holding, name);
    const key = identity(await directory(holding)), root = join(await realpath(holding), name);
    try {
      check(same(identity(await directory(dir)), identity(item.stat)), stale);
      await rename(dir, moved);
      await checkState();
      check(same(identity(await directory(holding)), key), stale);
      const tree = await inventory(moved);
      validHistory(record, tree);
      await unchanged(before, locked);
      for (const entry of tree.entries) {
        const path = join(moved, entry.name);
        check(await realpath(dirname(path)) === join(root, dirname(entry.name)), stale);
        const stat = await lstat(path);
        if (entry.directory) {
          check(stat.isDirectory() && same(identity(stat), entry.stat[0]), stale);
          await rmdir(path);
        } else {
          check(same(stamp(stat), entry.stat), stale);
          await unlink(path);
        }
      }
      await rmdir(moved);
      await locked();
      check(same(await receipt(historyFile(name)), record), stale);
      await unlink(historyFile(name));
    } finally {
      await locked();
      check(same(identity(await directory(holding)), key), stale);
      if (await exists(moved) && !await exists(dir)) await rename(moved, dir);
      if (!await exists(moved)) await rmdir(holding);
    }
    return '已清理所选历史构建。';
  }
  async function changeVersion(action, id) {
    check((action === 'rollback' || action === 'remove') && typeof id === 'string' && hex.test(id), '无效的版本操作或标识。');
    return exclusive(async locked => {
      const before = await pointer();
      const item = (await candidatesForHistory()).find(build => build.id === id);
      check(item, stale);
      await inactive(item, before);
      check(item.record, readOnly);
      return action === 'rollback' ? rollback(item, before, locked) : removeBuild(item, before, locked);
    }, false);
  }
  async function start() {
    const record = await receipt();
    check(record, mismatch);
    const app = appFor(record.id), snapshot = await eligible(app);
    const src = await approvedSource();
    await verify(src, record, true);
    check(sameRelease(await original(), src) && await eligible(app) === snapshot, '启动前原版或配置发生变化，请刷新后重试。');
    await launchServices(app);
    for (let i = 0; i < 20; i++) {
      await delay(250);
      if ((await processes(app)).editionRunning) return;
    }
    throw new MacError('未能确认 Claude 启动。请检查 macOS 提示或改用原版，不要降低安全设置。');
  }
  async function launch(kind) {
    if (kind === 'open') return exclusive(start);
    if (kind === 'data') { await directory(data); await launchServices(data); return; }
    if (kind === 'showCatalog') { await launchServices(fileURLToPath(new URL('../', import.meta.url))); return; }
    throw new MacError('不支持的 macOS 启动操作。');
  }
  async function native(op) {
    if (op === '--probe') return probe();
    if (op === '--resources') { const { version, resources } = await source(); return { version, resources }; }
    if (op === '--check-dictionary') return { ok: false, total: 0, error: 'macOS 不支持悬停翻译。' };
    if (op === '--verify-edition') {
      try { return { ok: true, ...await verify(await source(), await receipt(), true) }; }
      catch (e) { return { ok: false, matched: 0, traditional: 0, editionTools: false, toolsSwitch: false, editionManagement: false, error: reason(e, mismatch) }; }
    }
    if (op === '--open-edition') {
      try { await launch('open'); return { ok: true, error: null }; }
      catch (e) { return { ok: false, error: reason(e, '无法启动本地版。') }; }
    }
    throw new MacError('不支持的 macOS 操作。');
  }

  async function sign(copy, mainHash, webHash, id) {
    const { props, info, app } = copy;
    const table = { ...props.ElectronAsarIntegrity,
      ['Resources/' + mainFile]: { algorithm: 'SHA256', hash: mainHash },
      ['Resources/' + webFile]: { algorithm: 'SHA256', hash: webHash } };
    for (const [key, value] of Object.entries({ CFBundleIdentifier: localId, CFBundleName: 'Claude 3P',
      CFBundleDisplayName: 'Claude 3P（本地非官方）', CFBundleIconFile: iconName,
      ElectronAsarIntegrity: table, MagpieDesktopTools: toolsTag, MagpieManagerVersion: 1,
      MagpieBuildID: id, MagpieBuildArch: arch })) {
      const args = typeof value === 'string' ? ['-string', value] : ['-json', JSON.stringify(value)];
      await plist([Object.hasOwn(props, key) ? '-replace' : '-insert', key, ...args], info);
    }
    // Do not advertise the copy as a handler for the official login URLs or files.
    for (const key of ['CFBundleIconName', 'CFBundleIcons', 'CFBundleURLTypes', 'CFBundleDocumentTypes']) {
      if (Object.hasOwn(props, key)) await plist(['-remove', key], info);
    }
    try {
      // Only the outer bundle changed. Keep the signed helpers and runtime intact.
      await run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', '--identifier', localId,
        '--preserve-metadata=entitlements,flags,runtime', app]);
    } catch { throw new MacError('本地签名未完成，请检查 macOS 签名工具与策略，或使用原版。'); }
  }
  async function build({ transform, icon, log = () => {} }, locked) {
    check(typeof transform === 'function' && typeof icon === 'string' && isAbsolute(icon) && /\.icns$/i.test(icon));
    await file(icon, 16777216);
    const bytes = await readFile(icon);
    check(bytes.length > 8 && bytes.toString('ascii', 0, 4) === 'icns' && bytes.readUInt32BE(4) === bytes.length, '无效的 ICNS 图标。');
    const snapshot = await eligible();
    const src = await approvedSource();
    const before = await pointer();
    await preserve(before, src, locked);
    const dir = await mkdtemp(join(base, 'build-')), app = join(dir, appName);
    const id = basename(dir), root = identity(await directory(dir));
    let published = false, saved;
    try {
      log('复制并复核官方签名；原版程序和配置不会被更改。');
      await run('/usr/bin/ditto', ['--rsrc', '--extattr', '--qtn', src.app, app]);
      const copy = await bundle(app, true);
      check(sameRelease(copy, src), mismatch);
      const output = copy.resources, web = join(output, webFile), main = join(output, mainFile);
      await file(web); await unlink(web);
      log('生成简繁语言包。');
      const stats = validateStats(await transform({ source: src.resources, output }));
      await directory(dir); await bundleFiles(app);
      const header = await archive(web);
      check(header.layout && header.hash === stats.hash && header.chinese && (!stats.traditional || header.traditional), mismatch);
      const webDigest = await digest(web);

      log('匹配本机桌面工具接口；不修改用户配置或授予权限。');
      await file(main); await unlink(main);
      const input = join(src.resources, mainFile);
      await file(input);
      const mainHash = await transformDesktop(await readFile(input), main);
      await directory(dir);
      const { exe } = await bundleFiles(app);
      const desktop = await archive(main);
      check(desktop.layout && desktop.hash === mainHash && mainHash !== src.main.hash, '桌面工具构建未通过 ASAR 校验。');
      check(await digest(exe) === src.binary && await digest(copy.info) === await digest(src.info),
        '构建期间原版或副本发生变化，请刷新后重试。');
      const mainDigest = await digest(main), iconDigest = createHash('sha256').update(bytes).digest('hex');
      await writeFile(join(output, iconName), bytes, { flag: 'wx', mode: 0o600 });
      await compareBundle(src.app, app);
      log('仅对副本进行本地签名并校验。');
      await sign(copy, mainHash, stats.hash, id);
      const record = { kind: localId, id, arch, managerVersion: 1, version: src.version, source: src.binary, ...stats,
        sourceMain: src.main.hash, sourceWeb: src.web.hash, desktopTools: toolsTag, mainHash,
        binary: await digest(exe), mainDigest, webDigest, iconDigest };
      record.inventory = inventorySeal(record, await inventory(dir));
      const verified = await verify(src, record, true);
      check(verified.editionManagement, mismatch);
      check(sameRelease(await original(), src) && await eligible() === snapshot, '构建期间原版或 3P 配置发生变化，请重试。');
      await unchanged(before, locked);
      validHistory(record, await inventory(dir));
      await saveHistory(record);
      saved = record;
      await publish(record, before, locked);
      published = true;
      return { version: src.version, app, mainHash, ...verified };
    } finally {
      if (!published) {
        await locked();
        if (saved && same(await receipt(historyFile(id)), saved)) await unlink(historyFile(id));
        if (same(identity(await directory(dir)), root) && (await readdir(dir)).every(n => n === appName)) {
          await rm(dir, { recursive: true, force: true });
        }
      }
    }
  }
  return { native, launch, versions, changeVersion, build: options => exclusive(locked => build(options, locked)) };
}

function local() {
  check(process.platform === 'darwin' && process.getuid() !== 0, '请在 macOS 中以普通用户运行。');
  return createMacAdapter({ user: userInfo(), arch: process.arch, system: '/', run: command });
}
export async function macNative(op) { return local().native(op); }
export async function macLaunch(kind) { return local().launch(kind); }
export async function buildMac(options) { return local().build(options); }
export async function macVersions() { return local().versions(); }
export async function macChangeVersion(action, id) { return local().changeVersion(action, id); }
