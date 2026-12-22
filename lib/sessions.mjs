import { createHash, randomUUID } from 'node:crypto';
import { constants, link, lstat, open, readdir, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize, parse, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const sessions = 'claude-code-sessions';
const official = /^(?:AnthropicPBC\.)?Claude_[a-z0-9][a-z0-9._-]*$/i;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const local = value => typeof value === 'string' && /^local_/i.test(value) && uuid.test(value.slice(6));
const id = value => typeof value === 'string' && uuid.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const win = process.platform === 'win32';
const key = path => win ? path.toLowerCase() : path;
const quietMs = 60_000;
const limit = 10 * 1024 * 1024;
const changed = '会话目录或归档信息已变化，请重新预览。';
const choose = '会话目录与上次确认的配对不符，请检查账号并重新预览后开启同步。';

class Notice extends Error {}
function check(ok) { if (!ok) throw new Error(); }
function pathOf(value) {
  check(typeof value === 'string' && (win ? /^[a-z]:[\\/]/i : /^\/(?!\/)/).test(value));
  check(!/[\0\r\n]/.test(value) && !value.split(/[\\/]/).includes('..'));
  if (win) check(!value.slice(2).includes(':') && !/[. ](?:[\\/]|$)/.test(value));
  return resolve(value);
}

const stat = path => lstat(path, { bigint: true });
const identity = s => `${s.dev}:${s.ino}:${s.birthtimeNs}`;
const stamp = s => `${identity(s)}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.nlink}`;
async function optional(path) {
  try { return await stat(path); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// Check ancestors in order, before listing a directory or opening anything below it.
async function directory(path, allowMissing = false) {
  const root = parse(path).root;
  let dir = root, info;
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    dir = join(dir, part);
    info = await optional(dir);
    if (!info && allowMissing) return null;
    check(info?.isDirectory() && !info.isSymbolicLink());
  }
  return identity(info ?? await stat(root));
}

async function children(path, match) {
  if (!await directory(path, true)) return [];
  return (await readdir(path, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && (!match || match.test(entry.name)))
    .map(entry => join(path, entry.name));
}

async function discover(home, options) {
  const profiles = [];
  const add = root => {
    if (!options.loginStore) profiles.push(['login', join(root, 'Claude')]);
    if (!options.apiStore) profiles.push(['api', join(root, 'Claude-3p')]);
  };
  // A supplied home isolates discovery from the process's real AppData directories.
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') add(join(home, 'Library', 'Application Support'));
  else if (platform === 'win32') {
    const appData = (env, name) => pathOf(!options.home && process.env[env] || join(home, 'AppData', name));
    const root = appData('LOCALAPPDATA', 'Local');
    add(root);
    add(appData('APPDATA', 'Roaming'));
    async function migrated(root){
      if(!options.loginStore)for(const dir of await children(join(root,'Claude-Data'),official))profiles.push(['login',dir]);
    }
    await migrated(root);
    for (const dir of await children(join(root, 'Packages'), official)) {
      for (const name of ['Local', 'Roaming']) add(join(dir, 'LocalCache', name));
      await migrated(join(dir,'LocalCache','Local'));
    }
  } else throw new Notice('请在 Windows 或 macOS 上使用本机会话同步。');

  const found = { login: new Map(), api: new Map() };
  for (const [role, profile] of profiles) {
    for (const device of await children(join(profile, sessions))) {
      for (const org of await children(device)) found[role].set(key(org), org);
    }
  }
  return found;
}

async function pair(options) {
  for (const k of ['loginStore', 'apiStore', 'projectsDir']) check(options[k] == null || typeof options[k] === 'string');
  const home = pathOf(options.home ?? homedir());
  const found = options.loginStore && options.apiStore ? null : await discover(home, options);
  async function store(role, label) {
    let path = options[role + 'Store'];
    if (!path) {
      const buckets = found[role];
      if (!buckets.size) throw new Notice(role==='login'?'未找到原版登录会话目录。请先在官方版登录 Claude 账号，创建一条本机 Code 会话，再回到这里预览。':'未找到共用 3P 会话库。请先在官方 3P API 模式或 3P Claude Desktop 创建一条本机 Code 会话。');
      if (buckets.size > 1) throw new Notice(`发现多组${label}会话目录，请在 Magpie 插件配置中指定 ${role}Store。`);
      path = buckets.values().next().value;
    }
    path = pathOf(path);
    const root = dirname(dirname(path)), profile = dirname(root);
    const migrated = key(basename(dirname(profile))) === key('Claude-Data') && official.test(basename(profile));
    const expected = role === 'api' ? 'Claude-3p' : 'Claude';
    if (key(basename(root)) !== sessions || (key(basename(profile)) !== key(expected) && !(role === 'login' && migrated))) {
      throw new Notice(`${label}目录配置有误，请选择对应的 Code 设备和组织目录。`);
    }
    return path;
  }
  const login = await store('login', '原版登录'), api = await store('api', '第三方 API');
  const projects = pathOf(options.projectsDir || join(home, '.claude', 'projects'));
  const paths = [login, api, projects];
  check(projects !== parse(projects).root && new Set(paths.map(key)).size === paths.length);
  for (const a of paths) for (const b of paths) {
    if (a !== b) check(!key(a + sep).startsWith(key(b + sep)));
  }
  const ids = await Promise.all(paths.map(path => directory(path, true)));
  if (!ids[0] || !ids[1]) throw new Notice('指定的 Code 会话目录不存在，请检查账号及插件配置。');
  if (!ids[2]) throw new Notice('未找到本机 Code 历史目录，请检查历史文件是否仍在本机。');
  check(new Set(ids).size === 3);
  const binding = createHash('sha256').update(JSON.stringify([paths.map(key), ids])).digest('hex');
  return { login, api, projects, binding, paths, ids };
}

// Keep only the file version for the final check, never cache a transcript or raw descriptor.
async function inspect(path, read, history = false) {
  const before = await stat(path);
  check(before.isFile() && before.nlink === 1n && (history || before.size <= BigInt(limit)));
  if (history) check(Date.now() - Number(before.mtimeMs) >= quietMs);
  const version = stamp(before);
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    check(stamp(await file.stat({ bigint: true })) === version);
    const value = await read(file);
    check(stamp(await stat(path)) === version);
    return { path, version, value, mtime: Number(before.mtimeMs) };
  } finally { await file.close(); }
}

const decode = bytes => new TextDecoder('utf8', { fatal: true }).decode(bytes);
const text = async file => decode(await file.readFile());
async function archives(root, excluded, versions) {
  for (let level = 0; level < 4; level++, root = dirname(root)) {
    const path = join(root, 'archived-sessions.idx');
    if (!await optional(path)) { versions.set(path, null); continue; }
    const index = await inspect(path, text);
    versions.set(path, index.version);
    let groups;
    try { groups = JSON.parse(index.value); }
    catch { groups = index.value.split(/\r?\n/).filter(Boolean); }
    if (object(groups)) {
      check(groups.v === undefined || groups.v === 1);
      const keys = Object.keys(groups).filter(k => k !== 'v');
      check(keys.length && keys.every(k => ['archived', 'archivedSessionIds', 'ids', 'archivedSessions'].includes(k) && Array.isArray(groups[k])));
      groups = keys.flatMap(k => groups[k]);
    }
    check(Array.isArray(groups));
    for (const token of groups) {
      check(local(token) || id(token));
      excluded.add(token.replace(/^local_/i, '').toLowerCase());
    }
  }
}

const remoteFields = [
  'remote', 'isRemote', 'isRemoteSession', 'isCloud', 'movedToCloud', 'cloudSessionId', 'remoteSessionId', 'remoteHost',
  'ssh', 'sshConfig', 'sshRemote', 'sshHost', 'sshRemoteTranscriptPath', 'sshRemoteProcessId', 'wsl', 'wslConfig', 'wslDistro',
  'environmentId', 'startedFromEnvironmentId', 'sourceSessionDir', 'processName', 'stagedTranscriptPath'
];
function checkLocal(row) {
  check(object(row) && !remoteFields.some(k => row[k]) && (row.envScopeId ?? 'builtin_local') === 'builtin_local');
  check(row.backend == null || row.backend === 'local' || row.backend.kind === 'local');
}

function relationships(row) {
  const graph = {}, parents = new Set();
  function parent(value, visible = false) {
    check(local(value));
    if (visible || !row.lineageDetached) parents.add(value.toLowerCase());
    return value;
  }
  function flags(input, output, fields) {
    for (const name of fields) if (input[name] != null) {
      check(typeof input[name] === 'boolean');
      output[name] = input[name];
    }
  }
  const token = s => typeof s === 'string' && /^[\w.:-]{1,128}$/.test(s);
  flags(row, graph, ['lineageDetached']);
  if (row.lineageDetachedBy != null) {
    check(['user', 'agent'].includes(row.lineageDetachedBy));
    graph.lineageDetachedBy = row.lineageDetachedBy;
  }
  if (row.displayParentSessionId != null) graph.displayParentSessionId = parent(row.displayParentSessionId, true);
  if (row.forkedFromSessionId != null) graph.forkedFromSessionId = parent(row.forkedFromSessionId);
  if (row.forkedAtMessageUuid != null) {
    check(id(row.forkedAtMessageUuid));
    graph.forkedAtMessageUuid = row.forkedAtMessageUuid;
  }
  const spawn = row.spawnedFrom;
  if (spawn != null) {
    check(object(spawn) && token(spawn.taskId) && !spawn.deletedParent && !spawn.joinInFlight && !spawn.pendingPop);
    graph.spawnedFrom = { sessionId: parent(spawn.sessionId), taskId: spawn.taskId };
    flags(spawn, graph.spawnedFrom, ['sideSession', 'wakeParent', 'sharedCheckout', 'sharedFolder', 'handOff', 'userFork', 'btw']);
  }
  if (row.startChain != null) {
    const { firstSessionId, depth } = row.startChain;
    check(local(firstSessionId) && Number.isSafeInteger(depth) && depth >= 0);
    if (firstSessionId !== row.sessionId || depth) parent(firstSessionId);
    graph.startChain = { firstSessionId, depth };
    flags(row.startChain, graph.startChain, ['nobodyThere']);
  }
  if (row.lineage != null) {
    const { sessionId, kind, initiator } = row.lineage;
    check(token(kind) && token(initiator));
    graph.lineage = { sessionId: parent(sessionId), kind, initiator };
  }
  return { graph, parents };
}

// Build a fresh native record. Never spread the source, including nested relationship objects.
function descriptor(row, name) {
  checkLocal(row);
  check(local(row.sessionId) && row.sessionId === name.slice(0, -5));
  check((row.recordKind ?? 'ccd') === 'ccd' && ['local', 'claude-code'].includes(row.type ?? 'local'));
  check(['local', 'code', 'claude-code'].includes(row.sessionType ?? 'local'));
  check(['api', 'login', 'local', 'code'].includes(row.mode ?? 'local'));
  check(['claude-desktop', 'claude-desktop-3p', 'cli', 'claude-code', 'local'].includes(row.entrypoint ?? 'local'));
  check(!['isArchived', 'archived', 'deleted', 'isDeleted', 'deletedAt', 'tombstone', 'isTombstone', 'tombstonedAt',
    'transcriptUnavailable', 'active', 'isActive', 'isRunning', 'running', 'turnOpenAt', 'pendingCycle', 'inProgress',
    'isScratch', 'scratchOfferFolder', 'isScratchWorkspace', 'sharedTreeGone', 'runtime', 'cwdOverride',
    'workspacePath', 'environmentConfig', 'worktree', 'command', 'executable'].some(k => row[k]));
  for (const k of ['folderWorktrees', 'requestedAdditionalFolders', 'priorRemoteCliSessionIds', 'overflowRemoteCliSessionIds']) {
    check(row[k] == null || (Array.isArray(row[k]) && !row[k].length));
  }
  check(['idle', 'completed', 'stopped', 'finished', 'closed'].includes(row.status ?? 'idle'));
  const cwd = row.cwd || row.originCwd, originCwd = row.originCwd || cwd;
  const workspace = pathOf(cwd);
  pathOf(originCwd);
  const { graph, parents } = relationships(row);
  const cliSessionId = row.cliSessionId ?? row.unarchivedCliSessionId ?? row.sessionId.slice(6);
  check(id(cliSessionId));
  const data = { recordKind: 'ccd', sessionId: row.sessionId, cliSessionId, cwd, originCwd,
    envScopeId: 'builtin_local', isArchived: false, ...graph };
  if (row.worktreePath != null) {
    check(key(pathOf(row.worktreePath)) === key(workspace));
    data.worktreePath = row.worktreePath;
  } else check(!row.useWorktree && !row.worktreeName);
  for (const k of ['branch', 'sourceBranch', 'worktreeName']) if (row[k] != null) {
    check(typeof row[k] === 'string' && row[k].length <= 512 && !/[\x00-\x1f]/.test(row[k]));
    data[k] = row[k];
  }
  const histories = new Set([cliSessionId.toLowerCase()]);
  for (const k of ['preClearCliSessionId', 'unarchivedCliSessionId', 'priorCliSessionIds', 'overflowCliSessionIds', 'historyOnlyCliSessionId']) {
    if (row[k] == null) continue;
    const ids = k.endsWith('Ids') ? row[k] : [row[k]];
    check(Array.isArray(ids) && ids.every(id));
    for (const value of ids) histories.add(value.toLowerCase());
    data[k] = row[k];
  }
  const stable = { ...data };
  if (row.completedTurns != null) {
    check(Number.isSafeInteger(row.completedTurns) && row.completedTurns >= 0);
    data.completedTurns = row.completedTurns;
  }
  for (const k of ['createdAt', 'lastActivityAt']) if (row[k] != null) {
    const time = typeof row[k] === 'string' ? Date.parse(row[k]) : row[k];
    check(Number.isFinite(time) && time >= 0 && time < Date.now() - quietMs);
    data[k] = time;
  }
  return { data, stable, histories, parents, workspace, project: row.project };
}

async function scan(root, role, state) {
  for (const name of await readdir(root)) {
    const removed = /^(?:deleted_|\.?local_)([a-f0-9-]{36})(.*)$/i.exec(name);
    if (removed && (/^deleted_/i.test(name) || /\.(?:lock|tmp|partial)(?:\.|$)/i.test(removed[2]))) {
      state.excluded.add(removed[1].toLowerCase());
    }
    if (!/^local_.*\.json$/i.test(name)) continue;
    state.result[role + 'Count']++;
    const session = name.slice(0, -5).toLowerCase();
    const group = state.groups.get(session) ?? [];
    state.groups.set(session, group);
    const entry = { role, name };
    group.push(entry);
    // Reserve aliases even if this record is archived, remote, malformed or busy.
    const reserve = value => {
      if (!id(value)) return;
      const token = value.toLowerCase(), owner = state.aliases.get(token);
      if (owner && owner !== session) {
        state.excluded.add(owner.slice(6));
        state.excluded.add(session.slice(6));
      }
      state.aliases.set(token, session);
    };
    reserve(session.slice(6));
    try {
      const { value, ...file } = await inspect(join(root, name), async handle => JSON.parse(await text(handle)));
      if (local(value?.sessionId)) reserve(value.sessionId.slice(6));
      for (const [k, v] of Object.entries(value)) if (/cliSessionIds?$/i.test(k)) {
        for (const alias of Array.isArray(v) ? v : [v]) reserve(alias);
      }
      entry.file = file;
      entry.record = descriptor(value, name);
    } catch { /* Its name still blocks writes and use as a parent. */ }
  }
}

// Stream only a matching project's original JSONL. No message leaves this function.
async function verifyHistory(file, token, workspace) {
  let message = false, anchored = false, pending = '';
  function line(raw) {
    if (!raw.trim()) return;
    const row = JSON.parse(raw);
    checkLocal(row);
    if (row.type === 'relocated') {
      const moved = pathOf(row.relocatedCwd);
      anchored ||= key(moved) === key(workspace);
    } else if (row.type === 'user' || row.type === 'assistant') {
      check(!row.isSidechain && id(row.sessionId) && row.sessionId.toLowerCase() === token);
      check(typeof row.uuid === 'string' && row.uuid && row.message?.role === row.type);
      check(typeof row.message.content === 'string' || Array.isArray(row.message.content));
      const cwd = pathOf(row.cwd);
      anchored ||= key(cwd) === key(workspace);
      message = true;
    }
  }
  const decoder = new TextDecoder('utf8', { fatal: true });
  for await (const bytes of file.createReadStream({ autoClose: false })) {
    const lines = (pending + decoder.decode(bytes, { stream: true })).split('\n');
    pending = lines.pop();
    check(pending.length <= limit);
    for (const raw of lines) line(raw);
  }
  line(pending + decoder.decode());
  check(message && anchored);
}

async function historyFiles(record, state) {
  const { workspace, data, histories: tokens } = record;
  await directory(workspace);
  if (key(workspace) !== key(pathOf(data.originCwd))) await directory(pathOf(data.originCwd));
  const slug = key(normalize(data.cwd).replace(/[^a-z0-9]/gi, '-'));
  const matches = state.projects.filter(name => slug.length <= 200 ? key(name) === slug :
    key(name).startsWith(slug.slice(0, 200) + '-') && /^[\da-z-]+$/i.test(name.slice(201)));
  check(matches.length === 1 && (record.project == null || record.project === matches[0]));
  const project = join(state.pair.projects, matches[0]);
  await directory(project);
  if (!state.files.has(project)) {
    const names = new Map();
    for (const name of await readdir(project)) {
      const match = /^([\da-f-]{36})\.jsonl(\.(?:tmp|lock)\b.*)?$/i.exec(name);
      if (!match) continue;
      const base = match[1].toLowerCase();
      names.set(base, names.has(base) || match[2] ? null : name);
    }
    state.files.set(project, names);
  }
  const files = [];
  for (const token of tokens) {
    check(!state.excluded.has(token));
    const name = state.files.get(project).get(token);
    check(name);
    files.push(await inspect(join(project, name), file => verifyHistory(file, token, workspace), true));
  }
  return files;
}

// Visit a whole family before offering a child. A pending (null) visit also blocks cycles.
async function plan(state) {
  const actions = [], visited = new Map();
  async function visit(session) {
    if (visited.has(session)) return visited.get(session);
    visited.set(session, null);
    const group = state.groups.get(session);
    if (!group || group.length > 2 || group.some(e => !e.record) || state.excluded.has(session.slice(6))) return null;
    const [entry, other] = group;
    const { record } = entry;
    if (other && (entry.role === other.role || !isDeepStrictEqual(record.stable, other.record.stable))) return null;
    if ([...record.histories].some(token => state.excluded.has(token))) return null;
    const parents = [];
    for (const name of record.parents) {
      const parent = await visit(name);
      if (!parent) return null;
      parents.push(parent);
    }
    const item = { entry, parents, files: group.map(e => e.file) };
    if (!other) {
      if (Date.now() - entry.file.mtime < quietMs) return null;
      try { item.files.push(...await historyFiles(record, state)); }
      catch { return null; }
      item.to = entry.role === 'login' ? 'api' : 'login';
      actions.push(item);
    }
    visited.set(session, item);
    return item;
  }
  for (const session of state.groups.keys()) if (!await visit(session)) state.result.skipped++;
  return actions;
}

async function verifyPair(state) {
  const { paths, ids } = state.pair;
  for (const [i, path] of paths.entries()) {
    if (await directory(path, true) !== ids[i]) throw new Notice(choose);
  }
  for (const [path, expected] of state.versions) {
    const s = await optional(path);
    if ((s ? stamp(s) : null) !== expected) throw new Notice(changed);
  }
}

async function current(item, stores, seen = new Set()) {
  if (seen.has(item)) return;
  check(!item.failed);
  seen.add(item);
  for (const parent of item.parents) await current(parent, stores, seen);
  const { name } = item.entry;
  for (const root of [stores.api, stores.login]) {
    for (const marker of [name + '.tmp', name + '.lock', 'deleted_' + name.slice(6), 'deleted_' + name.slice(6, -5)]) {
      check(!await optional(join(root, marker)));
    }
  }
  for (const file of item.files) {
    if (/\.jsonl$/i.test(file.path)) {
      await directory(dirname(file.path));
      check(!await optional(file.path + '.lock') && !await optional(file.path + '.tmp'));
    }
    check(stamp(await stat(file.path)) === file.version);
  }
}

// link() atomically publishes a complete file only if the final name is unoccupied.
// A filesystem without hard links fails closed. No rename, update, or deletion of Desktop files.
async function publish(state, item) {
  const root = state.pair[item.to], target = join(root, item.entry.name);
  const stage = join(root, `.magpie-${randomUUID()}.tmp`);
  const data = { ...item.entry.record.data, entrypoint: item.to === 'api' ? 'claude-desktop-3p' : 'claude-desktop' };
  await verifyPair(state);
  const file = await open(stage, 'wx', 0o600);
  let owned;
  try {
    try {
      owned = identity(await file.stat({ bigint: true }));
      await file.writeFile(JSON.stringify(data) + '\n');
      await file.sync();
    } finally { await file.close(); }
    await verifyPair(state);
    await directory(item.entry.record.workspace);
    await current(item, state.pair);
    const info = await stat(stage);
    check(info.nlink === 1n && identity(info) === owned);
    state.signal?.throwIfAborted();
    if (state.authorized && !await state.authorized()) throw new Notice('同步已暂停，请检查配对和 Agent 设置。');
    state.signal?.throwIfAborted();
    await link(stage, target);
    state.result.created++;
    state.result[item.to === 'api' ? 'toApi' : 'toLogin']++;
  } finally {
    if (owned && await directory(root) === state.pair.ids[item.to === 'api' ? 1 : 0] && identity(await stat(stage)) === owned) {
      await unlink(stage);
    }
  }
  const info = await stat(target);
  check(identity(info) === owned && info.nlink === 1n);
  item.files.push({ path: target, version: stamp(info) });
}

async function run(options, write) {
  const result = { ready: false, binding: null, loginCount: 0, apiCount: 0,
    toLogin: 0, toApi: 0, skipped: 0, created: 0, issue: '' };
  try {
    if (write && !options.binding) throw new Notice('请先预览并确认要同步的两个会话目录。');
    options.signal?.throwIfAborted();
    const stores = await pair(options);
    if ((write || options.binding != null) && stores.binding !== options.binding) throw new Notice(choose);
    const state = { result, signal: options.signal, authorized: options.authorized, pair: stores, groups: new Map(), aliases: new Map(), excluded: new Set(),
      versions: new Map(), files: new Map(), projects: await readdir(stores.projects) };
    for (const role of ['login', 'api']) {
      try { await archives(stores[role], state.excluded, state.versions); }
      catch { throw new Notice('无法确认归档记录，已暂停同步。请检查本机 Code 归档索引。'); }
      await scan(stores[role], role, state);
    }
    const actions = await plan(state);
    await verifyPair(state);
    if (write && actions.length && (await pair(options)).binding !== options.binding) throw new Notice(choose);
    for (const item of actions) {
      options.signal?.throwIfAborted();
      if (!write) {
        result[item.to === 'api' ? 'toApi' : 'toLogin']++;
        continue;
      }
      const before = result.created;
      try {
        check(!item.parents.some(parent => parent.failed));
        await publish(state, item);
      } catch (e) {
        if (e instanceof Notice) throw e;
        if (result.created !== before) throw new Notice('入口已建立，但无法核实写入结果，请重新预览。');
        item.failed = true;
        result.skipped++;
        result.issue = '部分会话已变化或无法安全写入，已跳过。请稍后重新预览并检查目录权限。';
      }
    }
    result.binding = stores.binding;
    result.ready = true;
  } catch (error) {
    result.issue = error instanceof Notice ? error.message : '无法安全访问本机会话目录，请检查目录配置、文件权限及链接。';
  }
  return result;
}

/**
 * Read-only. loginStore/apiStore select an existing device/organization directory.
 * projectsDir defaults to ~/.claude/projects. Only tests override home and platform.
 * loginCount/apiCount count local entry files at scan time. skipped counts distinct
 * blocked sessions. toLogin/toApi predict additions. No paths or records are returned.
 */
export async function previewSessions(options = {}) { return run(options, false); }

// Serialize this process's timer and manual requests. link() arbitrates other processes.
let previous = Promise.resolve();
/** Pass the confirmed preview binding on every call. Replan each time. Directional
 * counts now report actual additions. created is their sum, even on a partial write. */
export async function syncSessions(options = {}) {
  const task = previous.then(() => run(options, true));
  previous = task.catch(() => {});
  return task;
}
