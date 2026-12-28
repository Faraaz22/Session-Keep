import assert from 'node:assert/strict';
import { filesWritten } from '../src/written.ts';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Archive, type FileVersion, type Manifest } from '../src/archive.ts';
import { CHUNK, pieces, RUN } from '../src/pieces.ts';
import { scan, scanInstructions } from '../src/capture.ts';
import { deriveKeys, fingerprint, newRecoveryKey, open, seal, unwrapMaster, wrapMaster } from '../src/crypto.ts';
import { attachedIn, checkSession, parse, readSession, toBlocks } from '../src/parse.ts';
import { turnsOf } from '../src/turns.ts';
import { findSecrets, MARKER } from '../src/secrets.ts';
import { refuseRealClaude, restore } from '../src/restore.ts';
import { SearchIndex } from '../src/search-index.ts';
import { sharePage } from '../app/share.ts';
import { projectLabels } from '../src/projects.ts';
import { isNewer } from '../src/version.ts';
import { runOnce } from '../src/watch.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const keys = deriveKeys(Buffer.alloc(32, 7));

let dir: string, claude: string, project: string, home: string;
let opened: { close(): void }[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sessionkeep-test-'));
  claude = join(dir, 'claude');
  project = join(claude, 'projects', '-code-app');
  home = join(dir, 'home');
  mkdirSync(project, { recursive: true });
});
afterEach(() => {
  for (const o of opened) o.close();
  opened = [];
  rmSync(dir, { recursive: true, force: true });
});

const writer = () => {
  const a = new Archive(home, keys, 'write');
  opened.push(a);
  return a;
};
const objects = () => readdirSync(join(home, 'archive/objects'), { recursive: true }).filter((n) => String(n).endsWith('.rcl')).map(String);
const content = (a: Archive, m: Manifest, path: string) => Buffer.concat([...a.read(m.files.find((f) => f.path === path)!)]);

let n = 0;
const rec = (type: string, uuid: string, parent: string | null, message: object, extra: object = {}) =>
  JSON.stringify({ type, uuid, parentUuid: parent, sessionId: ID, cwd: '/code/app', gitBranch: 'main', timestamp: new Date(1.78e12 + n++ * 1000).toISOString(), message, ...extra }) + '\n';
const user = (id: string, parent: string | null, text: string, extra = {}) => rec('user', id, parent, { role: 'user', content: text }, extra);
const claudeSays = (id: string, parent: string, msg: string, block: object) => rec('assistant', id, parent, { id: msg, role: 'assistant', content: [block] });
const call = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
const result = (id: string, parent: string, callId: string, text: string, extra = {}) =>
  rec('user', id, parent, { role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, content: text }] }, extra);

/** Split reply, parallel tools, large output, subagent, abandoned branch and compaction. */
function richSession() {
  const text = [
    user('u1', null, 'Why does the Prisma transaction timeout?'),
    claudeSays('a1', 'u1', 'm1', { type: 'text', text: 'Looking.' }),
    claudeSays('a2', 'a1', 'm1', call('t1', 'Read', { file_path: '/code/app/db.ts' })),
    claudeSays('a3', 'a2', 'm1', call('t2', 'Agent', { prompt: 'search' })),
    result('r1', 'a2', 't1', 'preview', { toolUseResult: { persistedOutputPath: `/x/${ID}/tool-results/big.txt` } }),
    result('r2', 'a3', 't2', 'done'),
    claudeSays('a4', 'r2', 'm2', { type: 'text', text: 'Raise maxWait.' }),
    user('old', 'a4', 'abandoned question'),
    claudeSays('old2', 'old', 'm3', { type: 'text', text: 'abandoned answer' }),
    user('u2', 'a4', 'better question'),
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 'u2' }) + '\n',
    user('s1', 'c1', 'Summary so far', { isCompactSummary: true }),
    claudeSays('a5', 's1', 'm4', { type: 'text', text: 'Final answer' }),
    JSON.stringify({ type: 'ai-title', aiTitle: 'Fix database error' }) + '\n',
    JSON.stringify({ type: 'brand-new-thing' }) + '\n',
  ].join('');
  mkdirSync(join(project, ID, 'subagents'), { recursive: true });
  mkdirSync(join(project, ID, 'tool-results'));
  writeFileSync(join(project, `${ID}.jsonl`), text);
  writeFileSync(join(project, ID, 'subagents/agent-1.jsonl'), user('x1', null, 'look for zebra code'));
  writeFileSync(join(project, ID, 'subagents/agent-1.meta.json'), JSON.stringify({ toolUseId: 't2', description: 'Find' }));
  writeFileSync(join(project, ID, 'tool-results/big.txt'), 'startmarker ' + 'x '.repeat(20_000) + ' endmarker');
}

test('encryption rejects altered, swapped and wrongly keyed files', () => {
  const file = seal(keys.archive, 'a', Buffer.from('hello'));
  assert.equal(open(keys.archive, 'a', file).toString(), 'hello');
  assert.throws(() => open(keys.archive, 'b', file));
  assert.throws(() => open(keys.index, 'a', file));
  for (const at of [0, 5, 30, file.length - 1]) {
    const bad = Buffer.from(file);
    bad[at]! ^= 1;
    assert.throws(() => open(keys.archive, 'a', bad));
  }
});

test('the recovery key opens the master key, even when typed loosely', () => {
  const master = randomBytes(32);
  const key = newRecoveryKey();
  const wrapped = wrapMaster(key, 'v', master);
  assert.deepEqual(unwrapMaster(key.toLowerCase().replaceAll('-', ' '), 'v', wrapped), master);
  assert.throws(() => unwrapMaster(newRecoveryKey(), 'v', wrapped));
});

test('captures exact bytes, including unknown files and chunk boundaries', () => {
  const a = writer();
  const sizes = [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK + 5];
  mkdirSync(join(project, ID, 'new-kind'), { recursive: true });
  const data = sizes.map((s) => randomBytes(s));
  data.forEach((d, i) => writeFileSync(join(project, ID, 'new-kind', `${i}.bin`), d));
  writeFileSync(join(project, `${ID}.jsonl`), 'not json, no newline');
  assert.deepEqual(scan(a, claude).failures, []);
  const m = a.find(ID);
  data.forEach((d, i) => assert.deepEqual(content(a, m, `${ID}/new-kind/${i}.bin`), d));
  assert.deepEqual(a.verify().problems, []);
  assert.equal(scan(a, claude).changed.length, 0);
});

test('growth replaces only the tail, and a rewrite keeps the old version', () => {
  const a = writer();
  const path = join(project, `${ID}.jsonl`);
  const first = randomBytes(CHUNK + 100);
  writeFileSync(path, first);
  scan(a, claude);
  for (let i = 0; i < 5; i++) {
    appendFileSync(path, randomBytes(50));
    scan(a, claude);
  }
  assert.equal(objects().length, 2);
  assert.equal(a.find(ID).files[0]!.previous.length, 0);
  writeFileSync(path, 'rewritten');
  scan(a, claude);
  const f = a.find(ID).files[0]!;
  assert.equal(f.previous.length, 1);
  assert.deepEqual(Buffer.concat([...a.read(f.previous[0]!)]).subarray(0, first.length), first);
  assert.deepEqual(a.verify().problems, []);
});

test('identical content is stored once and survives while anything uses it', () => {
  const a = writer();
  writeFileSync(join(project, `${ID}.jsonl`), 'same');
  writeFileSync(join(project, `${ID2}.jsonl`), 'same');
  scan(a, claude);
  assert.equal(objects().length, 1);
  appendFileSync(join(project, `${ID}.jsonl`), ' more');
  scan(a, claude);
  assert.equal(content(a, a.find(ID2), `${ID2}.jsonl`).toString(), 'same');
});

test('no readable conversation text or names are left on disk', () => {
  richSession();
  const a = writer();
  const index = new SearchIndex(home, keys.index);
  runOnce(a, index, claude);
  for (const name of readdirSync(home, { recursive: true, withFileTypes: true })) {
    if (!name.isFile()) continue;
    assert.ok(!name.name.includes(ID));
    const raw = readFileSync(join(name.parentPath, name.name)).toString('latin1');
    for (const word of ['Prisma', 'zebra', '-code-app', ID]) assert.ok(!raw.includes(word), `${word} in ${name.name}`);
  }
  index.close();
});

test('damage is reported, and an unreadable session list stops cleanup', () => {
  let a = writer();
  writeFileSync(join(project, `${ID}.jsonl`), 'one');
  scan(a, claude);
  const object = join(home, 'archive/objects', objects()[0]!);
  const good = readFileSync(object);
  writeFileSync(object, Buffer.concat([good.subarray(0, 40), Buffer.from([good[40]! ^ 1]), good.subarray(41)]));
  assert.equal(a.verify().problems.length, 1);
  writeFileSync(object, good);
  a.close();
  const list = join(home, 'archive/sessions', readdirSync(join(home, 'archive/sessions'))[0]!);
  writeFileSync(list, 'broken');
  a = writer();
  assert.equal(a.unreadable.length, 1);
  assert.ok(existsSync(object));
});

test('only one writer at a time, and a dead one does not block', () => {
  const lock = join(home, 'writer.lock');
  mkdirSync(home);
  writeFileSync(lock, String(process.ppid));
  assert.throws(() => new Archive(home, keys, 'write'), /already archiving/);
  assert.equal(readFileSync(lock, 'utf8'), String(process.ppid));
  writeFileSync(lock, '99999999');
  writer();
});

test('an unreadable folder is a failure, not a deletion; links are reported', () => {
  richSession();
  symlinkSync('/etc/hosts', join(project, ID, 'link'));
  const a = writer();
  assert.deepEqual(scan(a, claude).notArchived, [`-code-app/${ID}/link`]);
  chmodSync(project, 0);
  try {
    assert.equal(scan(a, claude).failures.length, 1);
    assert.ok(a.find(ID).files.every((f) => !f.originalDeleted));
  } finally {
    chmodSync(project, 0o700);
  }
  rmSync(join(claude, 'projects'), { recursive: true });
  assert.throws(() => scan(a, claude));
  assert.ok(a.find(ID).files.every((f) => !f.originalDeleted));
});

test('rebuilds a session with every part linked', () => {
  richSession();
  const a = writer();
  scan(a, claude);
  const m = a.find(ID);
  const { main, subagents } = readSession(a, m);
  assert.equal(main!.title, 'Fix database error');
  assert.deepEqual(main!.messages.map((x) => x.role), ['user', 'assistant', 'tool', 'tool', 'assistant', 'user', 'assistant', 'user', 'divider', 'summary', 'assistant']);
  assert.deepEqual(main!.messages.filter((x) => x.alternate).map((x) => x.blocks[0]!.text), ['abandoned question', 'abandoned answer']);
  assert.equal(main!.messages[1]!.blocks.length, 3);
  assert.equal(main!.messages[2]!.blocks[0]!.tool, 'Read');
  assert.equal(main!.messages[2]!.blocks[0]!.outputFile, 'big.txt');
  assert.deepEqual(main!.filesTouched, [{ path: '/code/app/db.ts', action: 'read' }]);
  assert.deepEqual(main!.unknown, { 'brand-new-thing': 1 });
  assert.equal(subagents[0]!.info.toolUseId, 't2');
  assert.deepEqual(checkSession(a, m).problems, []);
});

test('an unfinished last line is ignored, but a broken one is reported', () => {
  const good = user('u1', null, 'héllo 👋');
  const split = Buffer.from(good + '{"type":"us');
  const parts = Array.from(split, (_, i) => split.subarray(i, i + 1)); // cuts inside characters
  const c = parse('x', parts);
  assert.equal(c.messages[0]!.blocks[0]!.text, 'héllo 👋');
  assert.deepEqual(c.badLines, []);
  assert.deepEqual(parse('x', [Buffer.from(`broken\n${good}`)]).badLines, [1]);
});

test('search survives deletion of the original and a rebuild', () => {
  richSession();
  writeFileSync(join(project, `${ID2}.jsonl`), user('z', null, 'Style the pricing page'));
  const a = writer();
  let index = new SearchIndex(home, keys.index);
  runOnce(a, index, claude);
  rmSync(join(project, `${ID}.jsonl`));
  rmSync(join(project, ID), { recursive: true });
  runOnce(a, index, claude);
  const check = () => {
    const [hit] = index.search('How did I fix the Prisma transaction timeout?');
    assert.equal(hit!.sessionId, ID);
    assert.equal(hit!.message, 1);
    assert.equal(hit!.originalDeleted, true);
    for (const q of ['zebra', 'startmarker', 'endmarker', 'db.ts', 'database error']) assert.equal(index.search(q)[0]?.sessionId, ID, q);
    for (const q of ['"', '* OR (', '']) index.search(q);
    assert.equal(index.search('prisma', { project: 'other' }).length, 0);
    assert.equal(index.list().length, 2);
  };
  check();
  index.close();
  SearchIndex.remove(home);
  index = new SearchIndex(home, keys.index);
  assert.deepEqual(index.sync(a), []);
  check();
  index.close();
});

test('keeps memory files and every older version of them', () => {
  const memory = join(project, 'memory');
  mkdirSync(memory);
  writeFileSync(join(memory, 'MEMORY.md'), 'uses pnpm');
  writeFileSync(join(project, `${ID}.jsonl`), user('u1', null, 'hello'));
  const a = writer();
  const index = new SearchIndex(home, keys.index);
  const r = runOnce(a, index, claude);
  assert.deepEqual([r.failures, r.notArchived], [[], []]);
  appendFileSync(join(memory, 'MEMORY.md'), ' and vitest');
  runOnce(a, index, claude);
  writeFileSync(join(memory, 'MEMORY.md'), 'uses bun');
  runOnce(a, index, claude);
  const get = () => a.sessions.get('-code-app/memory')!.files[0]!;
  assert.deepEqual(get().previous.map((v) => Buffer.concat([...a.read(v)]).toString()), ['uses pnpm', 'uses pnpm and vitest']);
  assert.equal(index.search('bun')[0]!.kind, 'memory');
  rmSync(memory, { recursive: true });
  runOnce(a, index, claude);
  assert.equal(get().originalDeleted, true);
  assert.equal(content(a, a.sessions.get('-code-app/memory')!, 'memory/MEMORY.md').toString(), 'uses bun');
  assert.equal(index.search('bun')[0]!.originalDeleted, true);
  assert.equal(a.find('1').sessionId, ID);
  assert.throws(() => a.find('memory'));
  index.close();
});

test('finds CLAUDE.md files without mistaking a moved project for deleted files', () => {
  const code = join(dir, 'code');
  for (const f of ['CLAUDE.md', 'e2e/CLAUDE.md', 'a/b/c/CLAUDE.md', 'node_modules/x/CLAUDE.md', '.claude/rules/style.md', '.claude/other.md', 'README.md']) {
    mkdirSync(join(code, f, '..'), { recursive: true });
    writeFileSync(join(code, f), f);
  }
  writeFileSync(join(claude, 'CLAUDE.md'), 'everywhere');
  const a = writer();
  const projects = [{ dir: '-code', path: code }];
  const names = () => a.sessions.get('-code/instructions')!.files.map((f) => `${f.path.replace('instructions/', '')}${f.originalDeleted ? ' deleted' : ''}`).sort();
  scanInstructions(a, claude, projects);
  assert.deepEqual(names(), ['.claude/rules/style.md', 'CLAUDE.md']); // not a Git project, so only the top folder
  mkdirSync(join(code, '.git'));
  scanInstructions(a, claude, projects);
  assert.deepEqual(names(), ['.claude/rules/style.md', 'CLAUDE.md', 'e2e/CLAUDE.md']);
  assert.equal(content(a, a.sessions.get('every-project/instructions')!, 'instructions/CLAUDE.md').toString(), 'everywhere');
  scan(a, claude); // an ordinary pass must not mark them as deleted
  assert.ok(!names().join().includes('deleted'));
  rmSync(join(code, 'e2e/CLAUDE.md'));
  assert.equal(scanInstructions(a, claude, projects).changed.length, 1);
  assert.ok(names().includes('e2e/CLAUDE.md deleted'));
  rmSync(code, { recursive: true });
  assert.deepEqual(scanInstructions(a, claude, projects), { changed: [], failures: [], notArchived: [] });
  assert.ok(!names().includes('CLAUDE.md deleted'));
});

test('restore is exact and never overwrites, and exports avoid the real Claude folder', () => {
  richSession();
  const a = writer();
  scan(a, claude);
  const m = a.find(ID);
  assert.throws(() => restore(a, m, claude), /already exists/);
  const target = join(dir, 'other');
  assert.equal(restore(a, m, target).length, m.files.length);
  for (const f of m.files) assert.deepEqual(readFileSync(join(target, 'projects/-code-app', f.path)), readFileSync(join(project, f.path)));
  const partial = join(dir, 'partial/projects/-code-app');
  mkdirSync(partial, { recursive: true });
  writeFileSync(join(partial, `${ID}.jsonl`), 'mine');
  assert.throws(() => restore(a, m, join(dir, 'partial')), /already exists/);
  assert.deepEqual(readdirSync(partial), [`${ID}.jsonl`]);
  const real = join(homedir(), '.claude');
  symlinkSync(homedir(), join(dir, 'link'));
  for (const t of [real, join(real, 'x'), join(dir, 'link/.claude'), real.toUpperCase()]) assert.throws(() => refuseRealClaude(t), /own folder/);
});

test('gives a deleted session back to Claude, adding only what is missing', () => {
  richSession();
  const a = writer();
  scan(a, claude);
  const main = join(project, `${ID}.jsonl`);
  const original = readFileSync(main);
  rmSync(main);
  scan(a, claude);
  assert.equal(restore(a, a.find(ID), claude, { keepExisting: true }).length, 1);
  assert.deepEqual(readFileSync(main), original);
  scan(a, claude);
  const f = a.find(ID).files.find((x) => x.path === `${ID}.jsonl`)!;
  assert.deepEqual([f.originalDeleted, f.previous.length], [false, 0]);
  rmSync(main);
  writeFileSync(join(project, ID, 'tool-results/big.txt'), 'changed since');
  assert.throws(() => restore(a, a.find(ID), claude, { keepExisting: true }), /already exists/);
  assert.ok(!existsSync(main));
});

// Built from pieces so that no scanner mistakes this file for a leak.
const KEY = ['sk', 'ant', 'api03-Zx81kLmQ0vRt7Yp2Wn5Bc9Df'].join('-');
const PASSWORD = 'hunter2-Blue7';

test('finds likely secrets without drowning them in noise', () => {
  const pem = `-----BEGIN PRIVATE KEY-----\\n${'MIIEvQIBADANBg'.repeat(8)}\\n-----END PRIVATE KEY-----`;
  const text = `{"a":"export KEY=${KEY} and DB_PASSWORD=${PASSWORD}\\n","u":"postgres://app:s3cretPw@db.local/x","p":"${pem}"}
    password: process.env.PASSWORD1 token = your-token-here1 secret: string api_key="xxxxxxxx1" const tokenCount = 12345678 password=password`;
  const found = [...findSecrets([Buffer.from(text)])].map((f) => f.value);
  assert.deepEqual(found.sort(), [KEY, PASSWORD, 's3cretPw', pem].sort());
  // Found once each, wherever the file happens to be cut.
  for (const pad of [0, CHUNK - 40, CHUNK - 9010, CHUNK, 3 * CHUNK - 30]) {
    const data = Buffer.from(`${'word '.repeat(Math.ceil(pad / 5)).slice(0, pad)} KEY=${KEY} ${'tail '.repeat(4000)}`);
    const parts = Array.from({ length: Math.ceil(data.length / 700_000) }, (_, i) => data.subarray(i * 700_000, (i + 1) * 700_000));
    assert.deepEqual([...findSecrets(parts)].map((f) => f.value), [KEY], String(pad));
  }
});

test('a shared page holds only the chat, with secrets hidden and nothing active', () => {
  richSession();
  const path = join(project, `${ID}.jsonl`);
  // The password is recognisable only in the tool output, and Claude repeats it in a sentence.
  appendFileSync(path, [
    claudeSays('b1', 'a5', 'm5', call('t9', 'Read', { file_path: '/code/app/.env' })),
    result('b2', 'b1', 't9', `DB_PASSWORD=${PASSWORD}\nOTHER=tool-output-text`),
    claudeSays('b3', 'b2', 'm6', { type: 'thinking', thinking: 'private-thought' }),
    claudeSays('b4', 'b3', 'm7', { type: 'text', text: `I logged in with ${PASSWORD}. <script>alert(1)</script> ![x](https://example.com/x.png) [docs](https://example.com/docs) [bad](javascript:alert(1))` }),
    user('b5', 'b4', '<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>now</command-args>'),
    user('b6', 'b5', `<b>mine</b> ${KEY}`),
    rec('user', 'b7', 'b6', { role: 'user', content: [{ type: 'document', title: 'plan.csv', source: { type: 'text', media_type: 'text/plain', data: 'attached-contents' } }] }),
  ].join(''));
  const a = writer();
  scan(a, claude);
  const m = a.find(ID);
  const { title, html } = sharePage(readSession(a, m).main!, m.files.map((f) => a.read(f)));
  assert.equal(title, 'Fix database error');
  for (const s of ['Why does the Prisma', 'Raise maxWait.', 'better question', 'Final answer', 'I logged in with [hidden secret]', '&lt;b&gt;mine&lt;/b&gt; [hidden secret]', '/review now', 'plan.csv', 'href="https://example.com/docs"'])
    assert.ok(html.includes(s), s);
  for (const s of [PASSWORD, KEY, 'tool-output-text', 'private-thought', 'attached-contents', 'abandoned', 'Summary so far', 'startmarker', 'zebra', '/code/app', '<script', '<img', 'src=', 'javascript:'])
    assert.ok(!html.includes(s), s);
});

test('projects with the same folder name get names that tell them apart', () => {
  const p = (path: string | null, name = path!.split('/').at(-1)!) => ({ dir: path?.replaceAll('/', '-') ?? name, name, path });
  const names = (...all: ReturnType<typeof p>[]) => [...projectLabels(all).values()];
  assert.deepEqual(names(p('/code/shop'), p('/work/app'), p('/home/app')), ['shop', 'app (work)', 'app (home)']);
  assert.deepEqual(names(p('/a/client/app'), p('/b/client/app')), ['app (a/client)', 'app (b/client)']);
  assert.deepEqual(names(p('/app'), p('/x/app')), ['app (-app)', 'app (x)']);
  assert.equal(new Set(names(p('/x/app'), { dir: 'other', name: 'app', path: '/x/app' })).size, 2);
});

test('the sidebar choice is kept, encrypted, and survives a removal', () => {
  richSession();
  const a = writer();
  scan(a, claude);
  assert.equal(a.sidebar.only, false);
  const view = { only: true, chosen: ['-code-topsecretclient'], known: ['-code-app'], open: ['-code-app'], shut: 'x' };
  a.setSidebar(view);
  a.delete(`-code-app/${ID}`);
  a.close();
  assert.deepEqual(new Archive(home, keys).sidebar, view);
  assert.ok(!readFileSync(join(home, 'archive/library.rcl')).includes('topsecretclient'));
});

test('a removed secret is gone everywhere and never comes back', () => {
  const main = join(project, `${ID}.jsonl`);
  const contains = (a: Archive, text: string) =>
    [...a.sessions.values()].some((m) => m.files.some((f) => [f, ...f.previous].some((v) => Buffer.concat([...a.read(v)]).includes(text))));
  // One copy crosses a piece boundary, one has no "password" near it, and one is in an old version.
  const line = user('u1', null, `KEY=${KEY} DB_PASSWORD=${PASSWORD}`);
  const filler = user('u2', 'u1', 'x'.repeat(CHUNK - line.length - 230));
  writeFileSync(main, line + filler + user('u3', 'u2', `again ${PASSWORD} here ${KEY}`));
  mkdirSync(join(project, 'memory'));
  writeFileSync(join(project, 'memory/a.md'), `token=${KEY}`);
  const a = writer();
  let index = new SearchIndex(home, keys.index);
  runOnce(a, index, claude);
  writeFileSync(join(project, 'memory/a.md'), 'cleaned by hand');
  runOnce(a, index, claude);
  assert.equal(index.search('hunter2').length, 1);
  const found = a.secrets();
  assert.deepEqual(found.map((s) => s.value).sort(), [KEY, PASSWORD].sort());
  assert.ok(found.every((s) => !s.preview.includes(s.value)));

  a.removeSecrets(found.map((s) => s.value));
  assert.deepEqual(index.sync(a), []);
  index.compact();
  const check = (b: Archive) => {
    assert.ok(!contains(b, KEY) && !contains(b, PASSWORD));
    assert.equal(b.secrets().length, 0);
    assert.deepEqual(b.verify().problems, []);
    const used = new Set([...b.sessions.values()].flatMap((m) => m.files.flatMap((f) => [f, ...f.previous].flatMap((v) => v.chunks))));
    assert.deepEqual(new Set(objects().map((o) => o.slice(3, 67))), used, 'old pieces were left behind');
  };
  check(a);
  assert.equal(content(a, a.find(ID), `${ID}.jsonl`).toString().split(MARKER.toString()).length - 1, 4);
  assert.deepEqual(checkSession(a, a.find(ID)).problems, []);
  assert.equal(index.search('hunter2').length, 0);

  // Claude's own file still has both, and keeps growing.
  assert.equal(scan(a, claude).changed.length, 0);
  appendFileSync(main, user('u4', 'u3', `once more ${KEY}`));
  runOnce(a, index, claude);
  check(a);
  assert.match(content(a, a.find(ID), `${ID}.jsonl`).toString(), /once more \[removed secret\]/);
  assert.equal(a.find(ID).files[0]!.previous.length, 0);
  index.close();
  a.close();
  check(writer());
});

test('a removal interrupted by a crash is finished on the next start', () => {
  writeFileSync(join(project, `${ID}.jsonl`), user('u1', null, `KEY=${KEY}`));
  writeFileSync(join(project, `${ID2}.jsonl`), user('u1', null, 'private matter'));
  let a = writer();
  scan(a, claude);
  const commit = a.commit.bind(a);
  a.commit = () => { throw new Error('crash'); };
  assert.throws(() => a.removeSecrets([KEY]), /crash/);
  a.commit = commit;
  a.close();
  a = writer();
  assert.equal(a.secrets().length, 0);
  assert.match(content(a, a.find(ID), `${ID}.jsonl`).toString(), /removed secret/);
});

test('a deleted session stays deleted until allowed again', () => {
  richSession();
  writeFileSync(join(project, `${ID2}.jsonl`), user('u1', null, 'keep me'));
  let a = writer();
  const index = new SearchIndex(home, keys.index);
  runOnce(a, index, claude);
  const key = `-code-app/${ID}`;
  a.delete(key);
  index.sync(a);
  index.compact();
  assert.equal(index.search('prisma zebra').length, 0);
  assert.equal(objects().length, 1);
  appendFileSync(join(project, `${ID}.jsonl`), user('u9', null, 'continued'));
  runOnce(a, index, claude);
  a.close();
  a = writer();
  runOnce(a, index, claude);
  assert.deepEqual([...a.sessions.keys()], [`-code-app/${ID2}`]);
  a.allowAgain(key);
  runOnce(a, index, claude);
  assert.equal(a.sessions.size, 2);
  index.close();
});

const env = () => ({ ...process.env, SESSIONKEEP_HOME: home, SESSIONKEEP_KEY_FILE: join(dir, 'key'), CLAUDE_CONFIG_DIR: claude });
const cli = (args: string[], input = '') => spawnSync(process.execPath, [CLI, ...args], { env: env(), input, encoding: 'utf8' });

test('commands: set up, lose the key, recover it', () => {
  richSession();
  assert.equal(cli(['scan']).status, 1);
  const key = /([0-9A-Z]{4}-){7}[0-9A-Z]{4}/.exec(cli(['init']).stdout)![0];
  assert.equal(cli(['init']).status, 1);
  assert.equal(cli(['scan']).status, 0);
  assert.match(cli(['delete', '1111']).stderr, /--yes/);
  rmSync(join(dir, 'key'));
  assert.match(cli(['status']).stderr, /recover/);
  assert.match(cli(['recover'], `${newRecoveryKey()}\n`).stderr, /does not open/);
  assert.equal(cli(['recover'], `${key}\n`).status, 0);
  for (const c of [['status'], ['verify'], ['check'], ['sessions'], ['show', '1111'], ['search', 'prisma'], ['export', '--to', join(dir, 'out')]])
    assert.equal(cli(c).status, 0, c.join(' '));
});

test('the version list starts with the current version', () => {
  const read = (name: string) => readFileSync(join(import.meta.dirname, '..', name), 'utf8');
  const { version } = JSON.parse(read('package.json'));
  assert.equal(/^## (\S+) \(\d{4}-\d\d-\d\d\)\n\n- /m.exec(read('CHANGELOG.md'))?.[1], version);
});

test('cuts content the same way however it arrives, with embedded files on their own', () => {
  const image = (n: number) => randomBytes(n).toString('base64');
  const [a, b] = [image(40_000), image(1_700_000)];
  const text = (n: number) => 'some words, and more. '.repeat(Math.ceil(n / 22)).slice(0, n);
  const samples = [
    '', 'x', text(CHUNK), text(CHUNK + 1), a, `${a}"`, `"${b}"`, 'y'.repeat(RUN - 1), 'y'.repeat(RUN), 'y'.repeat(CHUNK), `"${'y'.repeat(2 * CHUNK)}"`,
    `${text(300)}"${a}"${text(90)}"${b}"${text(2.5 * CHUNK)}"${a}"${text(7)}`,
  ].map((s) => Buffer.from(s));
  for (const [i, sample] of samples.entries()) {
    const whole = [...pieces([sample])];
    assert.ok(Buffer.concat(whole).equals(sample), `sample ${i}`);
    assert.ok(whole.every((p) => p.length > 0 && p.length <= CHUNK));
    for (const size of [777, RUN - 1, 600_001, CHUNK]) {
      const parts = Array.from({ length: Math.ceil(sample.length / size) }, (_, n) => sample.subarray(n * size, (n + 1) * size));
      assert.deepEqual([...pieces(parts)].map((p) => p.length), whole.map((p) => p.length), `sample ${i} in parts of ${size}`);
    }
  }
  assert.equal([...pieces([samples.at(-1)!])].filter((p) => p.toString() === a).length, 2);
});

test('stores a repeated image once, across sessions too', () => {
  const data = randomBytes(300_000).toString('base64');
  const read = (id: string) => rec('user', id, null, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }] },
    { toolUseResult: { file: { base64: data } } });
  writeFileSync(join(project, `${ID}.jsonl`), read('a') + read('b'));
  writeFileSync(join(project, `${ID2}.jsonl`), read('c'));
  const a = writer();
  scan(a, claude);
  assert.ok(a.storedBytes() < 330_000, String(a.storedBytes())); // six copies would be 1.8 MB
  assert.deepEqual(a.verify().problems, []);
  const c = readSession(a, a.find(ID)).main!;
  const file = a.find(ID).files[0]!;
  for (const m of c.messages) {
    const b = m.blocks[0]!;
    assert.deepEqual(b.images, [{ type: 'image/png', item: 0 }]);
    const got = attachedIn(a.readRange(file, b.from!, b.to!).toString(), b.part, 0)!;
    assert.deepEqual([got.type, got.data.toString('base64')], ['image/png', data]);
  }
  a.delete(`-code-app/${ID}`);
  assert.deepEqual(a.verify().problems, []); // the other session still has its copy
});

test('finds attached files wherever Claude Code puts them, byte for byte', () => {
  const pdf = randomBytes(40_000), b64 = pdf.toString('base64');
  const doc = (title?: string) => ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 }, ...(title ? { title } : {}) });
  const att = (id: string, parent: string, attachment: object) => JSON.stringify({ type: 'attachment', uuid: id, parentUuid: parent, attachment }) + '\n';
  const call = (id: string, parent: string, t: string) => rec('assistant', id, parent, { id, role: 'assistant', content: [{ type: 'tool_use', id: t, name: 'Read', input: { file_path: '/x/report.pdf' } }] });
  writeFileSync(join(project, `${ID}.jsonl`), [
    rec('user', 'a', null, { role: 'user', content: [doc('../../etc/plan.pdf'), { type: 'document', title: 'notes.txt', source: { type: 'text', media_type: 'text/plain', data: 'héllo walrus' } }] }),
    rec('user', 'b', 'a', { role: 'user', content: 'see @list.md' }),
    att('c', 'b', { type: 'file', filename: '/x/list.md', content: { type: 'text', file: { filePath: '/x/list.md', content: 'buy a kumquat' } } }),
    att('d', 'c', { type: 'critical_system_reminder', content: 'internal' }),
    call('e', 'd', 't1'),
    rec('user', 'f', 'e', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'PDF read' }] }, { toolUseResult: { type: 'pdf', file: { filePath: '/x/report.pdf', base64: b64 } } }),
    rec('user', 'g', 'f', { role: 'user', content: [doc()] }, { isMeta: true }), // the same PDF again, for Claude
    call('h', 'g', 't2'),
    rec('user', 'i', 'h', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: [doc()] }] }),
    call('j', 'i', 't3'),
    rec('user', 'k', 'j', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: 'PDF read' }] }),
    rec('user', 'l', 'k', { role: 'user', content: [doc()] }, { isMeta: true }), // only here
  ].join(''));
  const a = writer();
  scan(a, claude);
  const m = a.find(ID), c = readSession(a, m).main!;
  const found = c.messages.flatMap((x, i) => x.blocks.flatMap((b) => (b.files ?? []).map((f) => {
    const got = attachedIn(a.readRange(m.files[0]!, b.from!, b.to!).toString(), b.part, f.item)!;
    assert.deepEqual([got.name, got.type, got.data.length], [f.name, f.type, f.size]);
    assert.ok(f.type !== 'application/pdf' || got.data.equals(pdf));
    return `${i} ${f.name} ${f.type === 'text/plain' ? got.data : f.size}`;
  })));
  assert.deepEqual(found, ['0 plan.pdf 40000', '0 notes.txt héllo walrus', '1 list.md buy a kumquat', '3 report.pdf 40000', '5 Document.pdf 40000', '7 Document.pdf 40000']);
  assert.equal(turnsOf(c)[0]!.title, 'plan.pdf');
  assert.deepEqual(checkSession(a, m).problems, []);
  assert.ok(!JSON.stringify(c).includes('internal'));
  assert.ok(a.storedBytes() < 80_000, String(a.storedBytes())); // the PDF is in there five times
});

test('only a higher version number is news', () => {
  for (const [theirs, news] of [['0.4.2', true], ['v1.0.0', true], ['0.10.0', true], ['0.4.1', false], ['0.3.9', false], ['', false], ['nonsense', false], ['1.0', false]] as const) assert.equal(isNewer(theirs, '0.4.1'), news, theirs);
});

test('damaged attachment records do no harm', () => {
  for (const c of [{ type: 'document' }, { type: 'document', source: { type: 'url', url: 'https://x' } }, { type: 'document', source: { type: 'base64', data: 5 } }]) {
    const [b] = toBlocks({ message: { content: [c] } }, 1);
    assert.deepEqual([b!.text, b!.files], ['[document]', undefined]);
  }
});

test('only offers real picture formats', () => {
  const as = (media_type: string) => toBlocks({ message: { content: [{ type: 'image', source: { type: 'base64', media_type, data: 'AAAA' } }] } }, 1)[0]!.images;
  assert.ok(as('image/webp'));
  assert.equal(as('image/svg+xml'), undefined);
  assert.equal(as('text/html'), undefined);
});

/** Rewrites the archive the way version 0.2 saved it: plain 1 MB pieces and no layout number. */
function saveTheOldWay(a: Archive) {
  for (const m of [...a.sessions.values()]) {
    const old = <T extends FileVersion>(v: T): T => {
      const all = Buffer.concat([...a.read(v)]);
      const chunks: string[] = [];
      for (let i = 0; i < all.length; i += CHUNK) {
        const part = all.subarray(i, i + CHUNK), id = fingerprint(keys, 'chunk', part);
        mkdirSync(join(home, 'archive/objects', id.slice(0, 2)), { recursive: true });
        writeFileSync(join(home, 'archive/objects', id.slice(0, 2), `${id}.rcl`), seal(keys.archive, `chunk:${id}`, part));
        chunks.push(id);
      }
      const { layout: _, ...rest } = v;
      return { ...rest, chunks } as T;
    };
    a.commit({ ...m, files: m.files.map((f) => ({ ...old(f), previous: f.previous.map(old) })) });
  }
}

test('converts an older archive without losing anything, even when interrupted or damaged', () => {
  const data = randomBytes(900_000).toString('base64');
  const main = join(project, `${ID}.jsonl`);
  writeFileSync(main, user('u1', null, `one ${data} two ${data} three`));
  writeFileSync(join(project, `${ID2}.jsonl`), user('u1', null, `again ${data}`));
  mkdirSync(join(project, 'memory'));
  writeFileSync(join(project, 'memory/a.md'), 'first');
  let a = writer();
  scan(a, claude);
  writeFileSync(join(project, 'memory/a.md'), 'second');
  scan(a, claude);
  const contents = (x: Archive) => [...x.sessions].map(([k, m]) => [k, m.files.map((f) => [f.path, f.savedAt, ...[f, ...f.previous].map((v) => v.sha256)])]).sort();
  const before = contents(a);
  saveTheOldWay(a);
  const big = a.storedBytes();
  assert.deepEqual(a.verify().problems, []);

  assert.ok(a.repackOne()); // stop after one file, as if the Mac was switched off
  a.close();
  a = writer();
  let turns = 0;
  while (a.repackOne()) assert.ok(++turns < 20);
  assert.ok(a.storedBytes() < big / 2, `${a.storedBytes()} of ${big}`);
  assert.deepEqual(contents(a), before);
  assert.deepEqual(a.verify().problems, []);
  const used = new Set([...a.sessions.values()].flatMap((m) => m.files.flatMap((f) => [f, ...f.previous].flatMap((v) => v.chunks))));
  assert.deepEqual(new Set(objects().map((o) => o.slice(3, 67))), used);
  assert.equal(scan(a, claude).changed.length, 0);
  assert.equal(a.repackOne(), false);

  // A damaged piece: that file stays as it is and is still reported, and the rest converts.
  saveTheOldWay(a);
  const id = a.find(ID).files[0]!.chunks[0]!;
  const path = join(home, 'archive/objects', id.slice(0, 2), `${id}.rcl`);
  writeFileSync(path, readFileSync(path).subarray(0, 500));
  turns = 0;
  while (a.repackOne()) assert.ok(++turns < 20);
  assert.equal(a.verify().problems.length, 1);
  assert.equal(a.find(ID).files[0]!.chunks[0], id);
});

test('works out which files a command changed', () => {
  const changed = (command: string) => filesWritten(command, '/Users/sam/shop').map((f) => (f.deleted ? '-' : '') + f.path.replace('/Users/sam/shop/', ''));
  const cases: [string, string[]][] = [
    ["cat > src/a.ts <<'E'\nif (x > y) rm('b.ts')\nE", ['src/a.ts']],
    ['cd src && sed -i \'\' -e "s/a/b/" a.ts b.ts; npm test > /dev/null 2>&1', ['src/a.ts', 'src/b.ts']],
    ["sed -i 's/a > b/c/' a.ts", ['a.ts']],
    ['(cd docs; echo hi >> x.md); echo done | tee log.txt', ['docs/x.md', 'log.txt']],
    ['S=/tmp/work; P=~/shop/lib; cp a.ts $S/a.ts; cp a.ts "$P/b.ts"', ['lib/b.ts']],
    ['for f in a b; do echo x > "$f.txt"; done', ['a.txt', 'b.txt']],
    ['mv old.ts src/new.ts && git rm -q gone.ts && rm -rf dist', ['-old.ts', 'src/new.ts', '-gone.ts']],
    ["python3 - <<'E'\ndef ed(f,*r):\n    s=open(f).read(); open(f,'w').write(s)\ned('src/a.ts',('x','y'))\ned('b.md',('x','y'))\nE", ['src/a.ts', 'b.md']],
    ["python3 - \"$PWD\" <<'E'\nimport json\nfor l in ['en','fr']:\n    print(json.load(open(f'x/{l}.json')))\nE", []],
    ["python3 - src/ <<'E'\nimport sys\nd=sys.argv[1]\nfor p,a in (('a.ts','1'),('b.ts','2')):\n    open(d+p,'w').write(a)\nE", ['src/a.ts', 'src/b.ts']],
    ["node -e \"const fs=require('fs'); fs.writeFileSync('out.json', '{}')\"", ['out.json']],
    ["python3 -c \"from pathlib import Path; p=Path('a.py'); p.write_text('x')\"", ['a.py']],
    ['git log > "$(date).txt"; ls -la | grep x; echo "a > b.ts"; # > c.ts', []],
    ['grep -rn "open(\'x.ts\',\'w\')" src; cat a.ts <b.ts', []],
  ];
  for (const [command, files] of cases) assert.deepEqual(changed(command), files, command);
  assert.equal(filesWritten("cat > a.ts <<'E'\none\ntwo\nE\n", '/x')[0]!.content, 'one\ntwo');
  // Broken or strange input must never stop a session from being read.
  const began = performance.now();
  for (const odd of ["'", '"', '$(', '${', '<<', "cat <<'E'", '>', '`', '\\', '((((', 'a'.repeat(300_000), 'for in', "python3 -c", '$('.repeat(2000), 'x=1; ' + 'x="$x$x$x"; '.repeat(200), `python3 -c "${'open(p+q,1);p=q+p;'.repeat(3000)}"`, 'for f in a b c d e f g h; do '.repeat(300) + '>$f$f$f$f']) filesWritten(odd, '/x');
  assert.ok(performance.now() - began < 3000, `took ${performance.now() - began} ms`);
});
