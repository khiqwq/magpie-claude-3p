import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { previewSessions, syncSessions } from '../lib/sessions.mjs';

const here = fileURLToPath(new URL('../', import.meta.url));
const old = new Date(Date.now() - 3_600_000);
const ages = path => utimes(path, old, old);
const pathFor = (dir, record) => join(dir, record.sessionId + '.json');
const bucket = profile => join(profile, 'claude-code-sessions', 'demo-device', 'demo-team');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const slug = cwd => cwd.replace(/[^a-z0-9]/gi, '-');
async function put(path, value) {
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  await ages(path);
}

// Every call includes a fresh home. Neither discovery nor workspace checks touch the host's profiles.
async function fixture(t, layout = 'classic') {
  const home = await mkdtemp(join(here, '.sessions-test-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const platform = layout === 'mac' ? 'darwin' : 'win32';
  const options = { home, platform };
  const local = join(home, 'AppData', 'Local'), mac = join(home, 'Library', 'Application Support');
  const profiles = {
    classic: join(local, 'Claude'), data: join(local, 'Claude-Data', 'AnthropicPBC.Claude_demo1'),
    package: join(local, 'Packages', 'Claude_demo2', 'LocalCache', 'Roaming', 'Claude'),
    migrated: join(local, 'Packages', 'Claude_demo2', 'LocalCache', 'Local', 'Claude-Data', 'Claude_demo2'), mac: join(mac, 'Claude')
  };
  const login = bucket(profiles[layout]);
  const api = bucket(join(layout === 'mac' ? mac : join(home, 'AppData', 'Roaming'), 'Claude-3p'));
  const cwd = join(home, '新 库'), projects = join(home, '.claude', 'projects'), project = join(projects, slug(cwd));
  for (const path of [login, api, cwd, project]) await mkdir(path, { recursive: true });
  function create(overrides) {
    return { recordKind: 'ccd', sessionId: 'local_' + randomUUID(), cliSessionId: randomUUID(), cwd,
      originCwd: cwd, completedTurns: 3, createdAt: old.valueOf(), lastActivityAt: old.valueOf(), ...overrides };
  }
  const pathOf = record => join(project, record.cliSessionId + '.jsonl');
  function message(record) {
    return { type: 'assistant', uuid: randomUUID(), cwd, sessionId: record.cliSessionId,
      message: { role: 'assistant', content: [{ type: 'text', text: 'SYNTHETIC_BODY' }] } };
  }
  async function add(dir, overrides, history = true) {
    const record = create(overrides);
    await put(pathFor(dir, record), record);
    if (history) await put(pathOf(record), JSON.stringify(message(record)) + '\n');
    return record;
  }
  async function sync() {
    const { binding } = await previewSessions(options);
    return syncSessions({ ...options, binding });
  }
  return { home, local, options, login, api, cwd, project, projects, create, pathOf, message, add, sync };
}

for (const layout of ['classic', 'data', 'package', 'migrated', 'mac']) {
  test(`会话发现和双向预览均只读 · ${layout}`, async t => {
    const f = await fixture(t, layout);
    const first = await f.add(f.login, { title: 'SYNTHETIC_TITLE', secret: 'SYNTHETIC_KEY', env: { token: 'SYNTHETIC_KEY' } });
    const second = await f.add(f.api, { entrypoint: 'claude-desktop-3p', originCwd: '' });
    const source = await readFile(pathFor(f.login, first));
    const history = await readFile(f.pathOf(first));
    const preview = await previewSessions(f.options);
    assert.match(preview.binding, /^[a-f0-9]{64}$/);
    assert.deepEqual(preview, { ready: true, binding: preview.binding, loginCount: 1, apiCount: 1,
      toLogin: 1, toApi: 1, skipped: 0, created: 0, issue: '' });
    assert.deepEqual(await readdir(f.login), [first.sessionId + '.json']);
    assert.deepEqual(await readdir(f.api), [second.sessionId + '.json']);
    const result = await syncSessions({ ...f.options, binding: preview.binding });
    assert.deepEqual(result, { ...preview, created: 2 });
    for (const [dir, record, entrypoint] of [[f.api, first, 'claude-desktop-3p'], [f.login, second, 'claude-desktop']]) {
      const item = await read(pathFor(dir, record));
      assert.equal(item.cliSessionId, record.cliSessionId);
      assert.equal(item.envScopeId, 'builtin_local');
      assert.equal(item.entrypoint, entrypoint);
      assert.equal(item.originCwd, f.cwd);
      assert.doesNotMatch(JSON.stringify(item), /SYNTHETIC|secret|"env"|title|message/);
    }
    assert.deepEqual(await readFile(pathFor(f.login, first)), source);
    assert.deepEqual(await readFile(f.pathOf(first)), history);
    assert.deepEqual(await f.sync(), { ...preview, loginCount: 2, apiCount: 2, toApi: 0, toLogin: 0 });
  });
}

test('未确认、账号变更、替换同名目录均不可沿用绑定', async t => {
  const f = await fixture(t, 'data');
  await f.add(f.login);
  const preview = await previewSessions(f.options);
  assert.equal(preview.ready, true);
  const approved = { ...f.options, binding: preview.binding };
  const checkRefusal = async options => {
    const result = await syncSessions(options);
    assert.equal(result.ready, false);
    assert.equal(result.binding, null);
    assert.ok(result.issue);
    assert.doesNotMatch(result.issue, /demo|sessions-test|[\\/]/);
    assert.equal(result.created, 0);
  };
  await checkRefusal(f.options);
  await checkRefusal({ ...f.options, binding: '0'.repeat(64) });
  const next = join(dirname(f.api), 'second-team');
  await mkdir(next);
  assert.match((await previewSessions(f.options)).issue, /多组.*apiStore/);
  await checkRefusal(approved);
  const explicit = { ...f.options, apiStore: f.api, loginStore: f.login, projectsDir: f.projects };
  assert.deepEqual(await previewSessions(explicit), preview);
  await checkRefusal({ ...approved, apiStore: f.login, loginStore: f.api });
  await rename(f.api, join(f.home, 'old'));
  await checkRefusal(approved);
  assert.deepEqual(await readdir(next), []);
  await rename(next, f.api);
  await checkRefusal(approved);
  assert.notEqual((await previewSessions(f.options)).binding, preview.binding);
  assert.deepEqual(await readdir(f.api), []);
});

test('缺失目录、相对路径、非官方目录和错误层级不参与配对', async t => {
  const f = await fixture(t);
  const unknown = bucket(join(f.local, 'Claude-Data', 'OtherCompany_demo'));
  await mkdir(unknown, { recursive: true });
  for (const extra of [{ loginStore: unknown }, { apiStore: dirname(f.api) }, { projectsDir: 'relative' },
    { projectsDir: f.api }, { projectsDir: join(f.home, 'missing') }, { apiStore: '\\\\server\\share' }]) {
    const result = await previewSessions({ ...f.options, ...extra });
    assert.equal(result.ready, false);
    assert.ok(result.issue);
    assert.equal(result.binding, null);
  }
  await rename(f.login, join(f.home, 'elsewhere'));
  assert.match((await previewSessions(f.options)).issue, /原版登录/);
  assert.deepEqual(await readdir(dirname(f.login)), []);
});

test('保留父子、分支、手动嵌套、工作树、前序历史，过滤嵌套私有字段', async t => {
  const f = await fixture(t);
  const parentId = 'local_ffffffff-ffff-4fff-8fff-fffffffffff1';
  const childId = 'local_00000000-0000-4000-8000-000000000001';
  const prior = randomUUID();
  const child = await f.add(f.login, { sessionId: childId, worktreePath: f.cwd, worktreeName: 'exp',
    branch: 'topic/filters', sourceBranch: 'develop', priorCliSessionIds: [prior],
    spawnedFrom: { sessionId: parentId, taskId: 'unit-test', sideSession: true, token: 'PRIVATE' },
    lineage: { sessionId: parentId, kind: 'spawn', initiator: 'user', body: 'PRIVATE' },
    startChain: { firstSessionId: parentId, depth: 1, extra: 'PRIVATE' } });
  const nested = await f.add(f.login, { displayParentSessionId: childId, forkedFromSessionId: parentId,
    forkedAtMessageUuid: randomUUID() });
  await f.add(f.login, { sessionId: parentId });
  const before = await previewSessions(f.options);
  assert.equal(before.toApi, 1);
  assert.equal(before.skipped, 2);
  const earlier = { ...child, cliSessionId: prior };
  await put(f.pathOf(earlier), f.message(earlier));
  const result = await f.sync();
  assert.equal(result.created, 3);
  const copy = await read(pathFor(f.api, child));
  for (const key of ['worktreePath', 'worktreeName', 'branch', 'sourceBranch', 'priorCliSessionIds']) {
    assert.deepEqual(copy[key], child[key]);
  }
  assert.equal(copy.lineage.sessionId, parentId);
  assert.equal(copy.spawnedFrom.taskId, 'unit-test');
  assert.equal(copy.startChain.depth, 1);
  assert.doesNotMatch(JSON.stringify(copy), /PRIVATE/);
  assert.equal((await read(pathFor(f.api, nested))).displayParentSessionId, childId);
});

test('不创建孤儿、循环、ID 冲突或已有目标，保留显式解除嵌套', async t => {
  const f = await fixture(t);
  const a = f.create(), b = f.create();
  await f.add(f.login, { ...a, displayParentSessionId: b.sessionId });
  await f.add(f.login, { ...b, displayParentSessionId: a.sessionId });
  await f.add(f.login, { displayParentSessionId: f.create().sessionId });
  const same = await f.add(f.login);
  const original = { ...same, cliSessionId: randomUUID() };
  await put(pathFor(f.api, same), original);
  await f.add(f.login, { displayParentSessionId: same.sessionId });
  const conflict = await f.add(f.login);
  await f.add(f.api, { priorCliSessionIds: [conflict.cliSessionId] });
  const busy = await f.add(f.login);
  await put(pathFor(f.api, busy), 'unfinished');
  const detached = await f.add(f.login, { lineageDetached: true, lineageDetachedBy: 'user', forkedFromSessionId: f.create().sessionId });
  const result = await f.sync();
  assert.equal(result.created, 1);
  assert.equal(result.skipped, 8);
  assert.equal((await read(pathFor(f.api, detached))).lineageDetached, true);
  assert.deepEqual(await read(pathFor(f.api, same)), original);
  assert.equal(await readFile(pathFor(f.api, busy), 'utf8'), 'unfinished');
});

test('跳过远程、归档、删除、活动中及刚写入的入口与历史', async t => {
  const f = await fixture(t);
  const unsupported = [
    { sshConfig: {} }, { wslConfig: {} }, { isRemote: true }, { entrypoint: 'ssh' }, { envScopeId: 'cloud' },
    { recordKind: 'cowork' }, { isArchived: true }, { deletedAt: old.valueOf() }, { isActive: true },
    { lastActivityAt: Date.now() }, { turnOpenAt: old.valueOf() }, { status: 'running' }, { cwd: 'relative' },
    { cliSessionId: '../untrusted' }, { worktreePath: f.home }, { originCwd: join(f.home, 'gone') }
  ];
  for (const record of unsupported) await f.add(f.login, record, false);
  const stale = await f.add(f.login), fresh = await f.add(f.login);
  await utimes(pathFor(f.login, fresh), new Date(), new Date());
  await utimes(f.pathOf(stale), new Date(), new Date());
  const deleted = await f.add(f.login), archived = await f.add(f.login);
  await put(join(f.api, 'deleted_' + deleted.sessionId.slice(6)), '');
  const index = join(f.api, 'archived-sessions.idx');
  await put(index, { v: 1, archived: [archived.sessionId] });
  const active = await f.add(f.login);
  await put(f.pathOf(active) + '.lock', '');
  const ok = await f.add(f.login);
  const result = await f.sync();
  assert.equal(result.skipped, unsupported.length + 5);
  assert.equal(result.created, 1);
  assert.equal((await read(pathFor(f.api, ok))).sessionId, ok.sessionId);
  await put(index, { v: 99, archived: [] });
  const broken = await previewSessions(f.options);
  assert.equal(broken.ready, false);
  assert.match(broken.issue, /归档/);
});

test('只承认原始、可验证、工作区匹配的消息历史', async t => {
  const f = await fixture(t);
  await f.add(f.api, {}, false);
  const bad = ['', '{}', 'not-json', { isSidechain: true }, { sessionId: randomUUID() },
    { cwd: f.home }, { message: { role: 'user' } }, { isCloud: true }];
  for (const overrides of bad) {
    const item = await f.add(f.api);
    await put(f.pathOf(item), typeof overrides === 'string' ? overrides : { ...f.message(item), ...overrides });
  }
  const corrupt = await f.add(f.api);
  await put(f.pathOf(corrupt), JSON.stringify(f.message(corrupt)) + '\n{');
  const ok = await f.add(f.api);
  await mkdir(join(f.project, ok.cliSessionId));
  await put(f.pathOf(ok), '﻿' + JSON.stringify({ ...f.message(ok), cwd: f.home }) + '\r\n' +
    JSON.stringify({ type: 'relocated', relocatedCwd: f.cwd }));
  const result = await f.sync();
  assert.equal(result.created, 1);
  assert.equal(result.skipped, bad.length + 2);
  assert.deepEqual(await readdir(f.login), [ok.sessionId + '.json']);
});

test('分块读取大行和多字节字符，拒绝无效编码、重复归属和错误目录中的历史', async t => {
  const f = await fixture(t);
  const ok = await f.add(f.api), broken = await f.add(f.api), wrong = await f.add(f.api);
  const row = f.message(ok);
  row.message.content = '模拟'.repeat(40_000);
  await put(f.pathOf(ok), JSON.stringify(row));
  const damaged = Buffer.from(JSON.stringify(f.message(broken)));
  damaged[damaged.indexOf('SYNTHETIC_BODY')] = 0xff;
  await writeFile(f.pathOf(broken), damaged);
  await ages(f.pathOf(broken));
  const elsewhere = join(f.projects, 'other-project');
  await mkdir(elsewhere);
  await rename(f.pathOf(wrong), join(elsewhere, basename(f.pathOf(wrong))));
  const duplicate = await f.add(f.api);
  await f.add(f.api, { cliSessionId: duplicate.cliSessionId });
  const result = await f.sync();
  assert.equal(result.created, 1);
  assert.equal(result.skipped, 4);
  assert.deepEqual(await readdir(f.login), [ok.sessionId + '.json']);
  assert.doesNotMatch(await readFile(pathFor(f.login, ok), 'utf8'), /模拟/);
});

test('自定义历史根目录和单边显式选择均绑定到实际目录', async t => {
  const f = await fixture(t, 'data');
  const item = await f.add(f.login);
  const preview = await previewSessions(f.options);
  const other = bucket(join(f.local, 'Claude-Data', 'Claude_other'));
  await mkdir(other, { recursive: true });
  assert.match((await previewSessions(f.options)).issue, /loginStore/);
  const projectsDir = join(f.home, 'custom', 'projects');
  await mkdir(dirname(projectsDir));
  await rename(f.projects, projectsDir);
  const options = { ...f.options, projectsDir, loginStore: f.login };
  const current = await previewSessions(options);
  assert.equal(current.toApi, 1);
  assert.notEqual(current.binding, preview.binding);
  const denied = await syncSessions({ ...options, binding: preview.binding });
  assert.equal(denied.ready, false);
  const done = await syncSessions({ ...options, binding: current.binding });
  assert.equal(done.created, 1);
  assert.deepEqual(await readdir(f.api), [item.sessionId + '.json']);
});

test('拒绝多重硬链接、符号链接、目录联接和联接下的历史', async t => {
  const f = await fixture(t);
  const a = await f.add(f.login), b = await f.add(f.login);
  await link(f.pathOf(a), join(f.home, 'second-history'));
  await link(pathFor(f.login, b), join(f.home, 'second-file'));
  assert.equal((await f.sync()).created, 0);
  await f.add(f.login);
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  const relocated = join(f.home, 'moved-project');
  await rename(f.project, relocated);
  await symlink(relocated, f.project, kind);
  assert.equal((await f.sync()).created, 0);
  const alternate = join(f.home, 'alternate');
  await rename(dirname(f.api), alternate);
  await symlink(alternate, dirname(f.api), kind);
  const denied = await previewSessions({ ...f.options, apiStore: f.api });
  assert.equal(denied.ready, false);
  assert.deepEqual(await readdir(join(alternate, basename(f.api))), []);
});

test('预览后新增删除标记、在写的临时文件、历史损坏都在同步前重新检查', async t => {
  const f = await fixture(t);
  const deleted = await f.add(f.api), busy = await f.add(f.api), damaged = await f.add(f.api);
  const parent = await f.add(f.api);
  await f.add(f.api, { displayParentSessionId: parent.sessionId });
  const preview = await previewSessions(f.options);
  assert.equal(preview.toLogin, 5);
  const marker = join(f.login, 'deleted_' + deleted.sessionId.slice(6) + '.json');
  await put(marker, '');
  await put(pathFor(f.api, busy) + '.tmp', 'still writing');
  await put(f.pathOf(damaged), 'invalid');
  await put(pathFor(f.api, parent), { ...parent, turnOpenAt: Date.now() });
  const result = await syncSessions({ ...f.options, binding: preview.binding });
  assert.equal(result.created, 0);
  assert.equal(result.skipped, 5);
  assert.deepEqual(await readdir(f.login), [basename(marker)]);
});

test('重复同步和多个模块实例并发发布不会覆盖入口或留下临时文件', async t => {
  const f = await fixture(t);
  const item = await f.add(f.api);
  const { binding } = await previewSessions(f.options);
  const other = await import('../lib/sessions.mjs?second');
  const approved = { ...f.options, binding };
  const results = await Promise.all([syncSessions(approved), syncSessions(approved), other.syncSessions(approved)]);
  assert.equal(results.reduce((n, r) => n + r.created, 0), 1);
  assert.deepEqual(await readdir(f.login), [item.sessionId + '.json']);
  const file = pathFor(f.login, item);
  const edited = { ...await read(file), title: '仅目标端修改' };
  await put(file, edited);
  assert.equal((await f.sync()).created, 0);
  assert.deepEqual(await read(file), edited);
});
