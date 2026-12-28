// Runs in its own process, so a large import never freezes the window.
import { basename, resolve } from 'node:path';
import { Archive, kindOf, sessionKey } from '../src/archive.ts';
import { isOriginalDeleted } from '../src/capture.ts';
import { errorText } from '../src/files.ts';
import { attachedIn, readSession, type Block, type Conversation, type Session } from '../src/parse.ts';
import { refuseRealClaude, restore } from '../src/restore.ts';
import { SearchIndex } from '../src/search-index.ts';
import { claudeHome, createVault, hasRecoveryKey, hasVault, archiveHome, recoverVault, replaceRecoveryKey, unlockVault } from '../src/vault.ts';
import { failures, turnsOf } from '../src/turns.ts';
import { watch } from '../src/watch.ts';
import { sharePage } from './share.ts';
import type { EngineApi, FileChanges, Status, ViewBlock } from './api.ts';

const CLIP = 3000;
const MAX_FULL = 1_000_000;
const RETRY = 5000;

process.umask(0o077);
const home = archiveHome();
let archive: Archive | undefined;
let index: SearchIndex | undefined;
let stopWatching: (() => void) | undefined;
let retry: NodeJS.Timeout | undefined;
let status: Status = { phase: 'starting', sessions: 0, memoryFiles: 0, originalsDeleted: 0, bytes: 0, stored: 0, problems: [], notArchived: [], revision: 0, hasRecoveryKey: false, deleted: [] };

const send = (message: unknown) => process.parentPort.postMessage(message);
const update = (change: Partial<Status>) => {
  status = { ...status, ...change };
  send({ status });
};

function counts(a: Archive): Partial<Status> {
  const all = [...a.sessions.values()];
  return {
    hasRecoveryKey: hasRecoveryKey(home),
    deleted: [...a.deleted],
    sessions: all.filter((m) => kindOf(m) === 'session').length,
    memoryFiles: all.filter((m) => kindOf(m) !== 'session').reduce((n, m) => n + m.files.length, 0),
    originalsDeleted: all.filter((m) => kindOf(m) === 'session' && isOriginalDeleted(m)).length,
    stored: a.storedBytes(),
    bytes: all.reduce((n, m) => n + m.files.reduce((x, f) => x + f.size, 0), 0),
  };
}

function shutDown() {
  clearTimeout(retry);
  stopWatching?.();
  index?.close();
  archive?.close();
  stopWatching = index = archive = undefined;
}

function start() {
  shutDown();
  if (!hasVault(home)) return update({ phase: 'needs-setup' });
  try {
    let keys;
    try {
      keys = unlockVault(home);
    } catch (e) {
      return update({ phase: 'needs-key', message: errorText(e) });
    }
    archive = new Archive(home, keys, 'write');
    const a = archive;
    try {
      index = new SearchIndex(home, keys.index);
    } catch {
      // The index holds nothing that the archive does not, so start it again.
      SearchIndex.remove(home);
      index = new SearchIndex(home, keys.index);
    }
    const first = a.sessions.size === 0;
    update({ phase: 'importing', message: undefined, ...counts(a) });
    let sent = 0;
    stopWatching = watch(a, index, claudeHome(), (r) => {
      update({
        phase: 'protecting', progress: undefined, ...counts(a),
        checkedAt: new Date().toISOString(), problems: [...a.unreadable, ...r.failures], notArchived: r.notArchived,
        revision: status.revision + (r.changed.length || status.phase === 'importing' ? 1 : 0),
      });
    }, {
      tidied: () => update(counts(a)),
      progress: (done, total) => {
        if (status.phase !== 'importing' || !first || Date.now() - sent < 100) return;
        sent = Date.now();
        update({ progress: { done, total } });
      },
    });
  } catch (e) {
    // For example, a terminal "watch" is running. Keep trying instead of giving up quietly.
    shutDown();
    update({ phase: 'stopped', message: errorText(e) });
    retry = setTimeout(start, RETRY);
  }
}

const ready = () => {
  if (!archive || !index) throw new Error('Sessionkeep is not ready yet');
  return { archive, index };
};
const manifest = (key: string) => {
  const m = ready().archive.sessions.get(key);
  if (!m) throw new Error('this session is no longer in the archive');
  return m;
};

let cached: { of: unknown; session: Session } | undefined;
function load(key: string, agent?: string): { session: Session; conversation: Conversation } {
  const m = manifest(key);
  if (cached?.of !== m) cached = { of: m, session: readSession(ready().archive, m) };
  const { session } = cached!;
  const conversation = agent ? session.subagents.find((s) => agentId(s.conversation) === agent)?.conversation : session.main;
  if (!conversation) throw new Error(agent ? 'this subagent was not saved' : 'this session has no main conversation file');
  return { session, conversation };
}
const agentId = (c: Conversation) => basename(c.path, '.jsonl');
const clip = (b: Block): ViewBlock => {
  const clipped = Boolean(b.outputFile) || (b.kind !== 'text' && b.text.length > CLIP);
  return { ...b, changes: undefined, clipped, text: clipped ? b.text.slice(0, CLIP) : b.text };
};

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const resumeCommand = (cwd: string | undefined, id: string, folder?: string) =>
  `${cwd ? `cd ${quote(cwd)} && ` : ''}${folder ? `CLAUDE_CONFIG_DIR=${quote(folder)} ` : ''}claude --resume ${id}`;

const isCommand = (b: Block) => b.kind === 'tool_call' && b.tool === 'Bash';
const commandOf = (b: Block) => /^command: ([\s\S]*?)(?=\n(?:description|timeout|run_in_background|dangerouslyDisableSandbox): |$(?![\s\S]))/m.exec(b.text)?.[1] ?? b.text;
/** The conversation asked for. The main one also counts what its subagents changed. */
function written(key: string, agent?: string): [Conversation, string | undefined][] {
  const { session, conversation } = load(key, agent);
  return [[conversation, undefined], ...(agent ? [] : session.subagents.map((s): [Conversation, string] => [s.conversation, agentId(s.conversation)]))];
}
/** Lines that differ, ignoring what is the same at both ends. */
function lineCounts(before: string, after: string) {
  const a = before ? before.split('\n') : [], b = after ? after.split('\n') : [];
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { removed: a.length - start - end, added: b.length - start - end };
}

/** Index first, so removed text is gone from there before we report success. */
function afterRemoval() {
  const { archive, index } = ready();
  cached = undefined;
  const failures = index.sync(archive);
  index.compact();
  update({ ...counts(archive), revision: status.revision + 1 });
  if (failures.length) throw new Error(failures[0]);
}
let secretsFound = new Map<string, string>();

const api: EngineApi = {
  setup() {
    createVault(home);
    setTimeout(start);
  },
  recover(key) {
    recoverVault(home, key);
    setTimeout(start, 50);
  },
  newRecoveryKey() {
    const key = replaceRecoveryKey(home);
    update({ hasRecoveryKey: true });
    return key;
  },
  sessions: () => ready().index.list(),
  sidebar: () => ready().archive.sidebar,
  setSidebar: (view) => ready().archive.setSidebar(view),
  search: (question, project) => ready().index.search(question, { limit: 50, ...(project ? { project } : {}) }),
  session(key, agent, from, count) {
    const m = manifest(key);
    const { session, conversation: c } = load(key, agent);
    const total = c.messages.length;
    const turns = m.sessionId === 'memory' || m.sessionId === 'instructions' ? [] : turnsOf(c);
    // Start at the beginning of a turn, unless that is very far back.
    const near = turns.findLast((t) => t.seq <= from + 1);
    const wanted = near && from + 1 - near.seq < 300 ? near.seq - 1 : Math.floor(from);
    const begin = Math.max(0, Math.min(wanted, total));
    const stop = Math.floor(from) + Math.min(count, 3000);
    const until = turns.find((t) => t.seq <= stop && t.last >= stop);
    const end = until && until.last - stop < 300 ? until.last : stop;
    return {
      resume: resumeCommand(c.cwd, m.sessionId),
      key, kind: kindOf(m), sessionId: m.sessionId, title: session.main?.title ?? 'Untitled session', cwd: c.cwd, branch: c.branch, start: c.start, end: c.end,
      originalDeleted: isOriginalDeleted(m), agent, total, from: begin, turns, filesEdited: new Set(written(key, agent).flatMap(([x]) => x.filesTouched.filter((f) => f.action === 'edited').map((f) => f.path))).size,
      commands: c.messages.reduce((n, x) => n + x.blocks.filter(isCommand).length, 0),
      messages: c.messages.slice(begin, end).map((msg, i) => ({ ...msg, seq: begin + i + 1, blocks: msg.blocks.map(clip) })),
      subagents: session.subagents.map((s) => ({ id: agentId(s.conversation), description: s.info.description, toolUseId: s.info.toolUseId })),
    };
  },
  block(key, agent, line, part) {
    const m = manifest(key);
    const b = load(key, agent).conversation.messages.flatMap((x) => x.blocks).find((x) => x.line === line && x.part === part);
    if (!b) throw new Error('this part was not found');
    const file = b.outputFile && m.files.find((f) => basename(f.path) === b.outputFile);
    if (!file) return { text: b.text.slice(0, MAX_FULL), cut: b.text.length > MAX_FULL };
    const parts: Buffer[] = [];
    let size = 0;
    for (const chunk of ready().archive.read(file)) {
      parts.push(chunk);
      size += chunk.length;
      if (size >= MAX_FULL) break;
    }
    return { text: Buffer.concat(parts).subarray(0, MAX_FULL).toString('utf8'), cut: file.size > MAX_FULL };
  },
  attached(key, agent, line, part, item) {
    const { conversation: c } = load(key, agent);
    const b = c.messages.flatMap((x) => x.blocks).find((x) => x.line === line && x.part === part && (x.images || x.files));
    const file = manifest(key).files.find((f) => f.path === c.path);
    const found = b && file && attachedIn(ready().archive.readRange(file, b.from!, b.to!).toString('utf8'), part, item);
    if (!found?.data.length) throw new Error('this file could not be read');
    return { ...found, data: new Uint8Array(found.data) };
  },
  commands(key, agent) {
    const c = load(key, agent).conversation;
    const failed = failures(c);
    return c.messages.flatMap((m, i) => m.blocks.filter(isCommand).map((b) => ({
      seq: i + 1, time: m.time, failed: failed.has(b.toolUseId ?? ''),
      text: commandOf(b).slice(0, CLIP),
    })));
  },
  changes(key, agent) {
    const files = new Map<string, FileChanges>();
    for (const [c, id] of written(key, agent)) {
      const failed = failures(c);
      c.messages.forEach((m, i) => {
        for (const b of m.blocks)
          for (const { path, before, after, by } of b.changes ?? []) {
            if (!files.has(path)) files.set(path, { path, added: 0, removed: 0, changes: [] });
            const f = files.get(path)!;
            const bad = failed.has(b.toolUseId ?? '');
            if (!bad) {
              const n = lineCounts(before, after);
              f.added += n.added;
              f.removed += n.removed;
            }
            const max = 20_000, command = by && by !== 'written' ? commandOf(b) : undefined;
            f.changes.push({ seq: i + 1, agent: id, time: m.time, failed: bad, before: before.slice(0, max), after: after.slice(0, max), cut: before.length > max || after.length > max || (command?.length ?? 0) > CLIP, by, command: command?.slice(0, CLIP) });
          }
      });
    }
    for (const f of files.values()) f.changes.sort((x, y) => (x.time ?? '').localeCompare(y.time ?? ''));
    return [...files.values()];
  },
  secrets() {
    const { archive } = ready();
    const found = archive.secrets();
    secretsFound = new Map(found.map((s) => [s.id, s.value]));
    const titles = new Map(ready().index.list().map((r) => [r.key, r.title]));
    return found.map(({ value: _, ...s }) => ({ ...s, titles: s.sessions.map((k) => titles.get(k) ?? 'Untitled session') }));
  },
  secretValue(id) {
    const value = secretsFound.get(id);
    if (value === undefined) throw new Error('look for secrets again first');
    return value;
  },
  removeSecrets(ids) {
    const values = ids.map((id) => api.secretValue(id));
    ready().archive.removeSecrets(values);
    for (const id of ids) secretsFound.delete(id);
    afterRemoval();
  },
  ignoreSecret: (id) => ready().archive.ignoreSecret(id),
  deleteSession(key) {
    ready().archive.delete(key);
    afterRemoval();
  },
  allowAgain(key) {
    const { archive } = ready();
    archive.allowAgain(key);
    update({ ...counts(archive) });
  },
  memoryVersion(key, path, version) {
    const m = manifest(key);
    const v = m.files.find((f) => f.path === `${m.sessionId}/${path}`)?.previous[version];
    if (!v) throw new Error('this version was not found');
    return Buffer.concat([...ready().archive.read(v)]).toString('utf8').slice(0, MAX_FULL);
  },
  find(key, agent, text) {
    const wanted = text.toLowerCase();
    if (!wanted) return [];
    return load(key, agent).conversation.messages.flatMap((m, i) => (m.blocks.some((b) => b.text.toLowerCase().includes(wanted)) ? [i + 1] : []));
  },
  verify: () => ready().archive.verify(),
  restore(key, target) {
    const m = manifest(key);
    if (kindOf(m) !== 'session') throw new Error('memory files can be copied or exported, not resumed');
    const cwd = load(key).conversation.cwd;
    const files = restore(ready().archive, m, resolve(target ?? claudeHome()), { keepExisting: true }).length;
    return { files, command: resumeCommand(cwd, m.sessionId, target && resolve(target)) };
  },
  exportAll(target) {
    refuseRealClaude(target);
    const a = ready().archive;
    const problems = [...a.unreadable];
    let files = 0;
    for (const m of a.sessions.values())
      try {
        files += restore(a, m, resolve(target)).length;
      } catch (e) {
        problems.push(`${sessionKey(m)}: ${errorText(e)}`);
      }
    return { files, problems };
  },
  share(key) {
    const m = manifest(key);
    if (kindOf(m) !== 'session') throw new Error('only sessions can be shared');
    const { archive } = ready();
    return sharePage(load(key).conversation, m.files.map((f) => archive.read(f)));
  },
};

process.parentPort.on('message', ({ data }: { data: { id: number; name: keyof EngineApi; args: never[] } | 'stop' }) => {
  if (data === 'stop') {
    shutDown();
    process.exit(0);
  }
  try {
    send({ id: data.id, result: (api[data.name] as (...a: never[]) => unknown)(...data.args) });
  } catch (e) {
    send({ id: data.id, error: errorText(e) });
  }
});
start();
