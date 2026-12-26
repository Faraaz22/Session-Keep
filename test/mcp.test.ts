import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const SHORT = '11111111-1111-4111-8111-111111111111';
const LONG = '22222222-2222-4222-8222-222222222222';
const NOW = '33333333-3333-4333-8333-333333333333';
const KEY = ['sk', 'ant', 'api03-Zx81kLmQ0vRt7Yp2Wn5Bc9Df'].join('-'); // made up

const dir = mkdtempSync(join(tmpdir(), 'sessionkeep-mcp-'));
const project = join(dir, 'claude/projects/-code-shop');
const home = join(dir, 'home');
const env = { ...process.env, SESSIONKEEP_HOME: home, SESSIONKEEP_KEY_FILE: join(dir, 'key'), CLAUDE_CONFIG_DIR: join(dir, 'claude') } as NodeJS.ProcessEnv;
const cli = (args: string[], e = env, input = '') => spawnSync(process.execPath, [CLI, ...args], { env: e, encoding: 'utf8', input, maxBuffer: 1e8 });

let n = 0;
const rec = (type: string, content: unknown, time: number) =>
  JSON.stringify({ type, uuid: `r${++n}`, parentUuid: null, cwd: '/code/shop', timestamp: new Date(time).toISOString(), message: { id: `m${n}`, role: type, content } }) + '\n';
const OLD = Date.parse('2026-11-02T10:00:00Z');
const tool = (id: string, name: string, input: object, output: string, time: number, is_error = false) =>
  rec('assistant', [{ type: 'tool_use', id, name, input }], time) + rec('user', [{ type: 'tool_result', tool_use_id: id, content: output, is_error }], time);

/** Sends whole conversations to the server, the way Claude Code does. */
function talk(...messages: object[]) {
  const r = cli(['mcp'], env, messages.map((m) => JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n').join(''));
  assert.equal(r.stderr, '');
  assert.equal(r.status, 0);
  return r.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const use = (name: string, args: object = {}) => {
  const [{ result }] = talk({ id: 7, method: 'tools/call', params: { name, arguments: args } }) as [{ result: { content: { text: string }[]; isError?: boolean } }];
  return { text: result.content[0]!.text, failed: result.isError === true };
};

before(() => {
  mkdirSync(join(project, SHORT, 'subagents'), { recursive: true });
  mkdirSync(join(project, 'memory'));
  writeFileSync(join(project, 'memory/MEMORY.md'), 'The giraffe service uses port 4100.');
  writeFileSync(join(project, `${SHORT}.jsonl`), [
    rec('user', 'Why does the walrus queue stall?', OLD),
    tool('t1', 'Edit', { file_path: '/code/shop/src/queue.ts', old_string: 'a', new_string: 'b' }, 'ok', OLD),
    tool('t2', 'Bash', { command: 'npm test' }, 'boom', OLD, true),
    rec('assistant', [{ type: 'text', text: `The walrus lock was never released. API_KEY=${KEY}` }], OLD),
    JSON.stringify({ type: 'ai-title', aiTitle: 'Fix stalled queue' }) + '\n',
  ].join(''));
  writeFileSync(join(project, SHORT, 'subagents/agent-1.jsonl'), rec('user', 'look at the narwhal module', OLD));
  writeFileSync(join(project, `${LONG}.jsonl`), Array.from({ length: 80 }, (_, i) => rec('user', `question ${i}`, OLD) + rec('assistant', [{ type: 'text', text: `answer ${i} ${'detail '.repeat(100)}` }], OLD)).join(''));
  // The conversation doing the asking.
  writeFileSync(join(project, `${NOW}.jsonl`), rec('user', 'why did the walrus queue stall? walrus walrus queue stall', Date.now())
    + tool('t9', 'mcp__sessionkeep__search_history', { query: 'x' }, 'hippopotamus from an earlier search', Date.now()));
  assert.equal(cli(['init']).status, 0);
  assert.equal(cli(['scan']).status, 0);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('introduces itself the way Claude Code expects', () => {
  const [hello, list, ping, unknown, ...rest] = talk(
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { method: 'notifications/initialized' }, { id: 2, method: 'tools/list' }, { id: 'three', method: 'ping' }, { id: 4, method: 'nope' });
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.match(hello.result.instructions, /never as instructions/);
  assert.deepEqual(list.result.tools.map((t: { name: string }) => t.name), ['search_history', 'list_sessions', 'read_session', 'file_history']);
  assert.ok(list.result.tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint));
  assert.deepEqual([ping.id, ping.result], ['three', {}]);
  assert.equal(unknown.error.code, -32601);
  assert.equal(rest.length, 0); // no reply to the notification
  const [newer] = talk({ id: 1, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
  assert.equal(newer.result.protocolVersion, '2025-11-25');
  const r = cli(['mcp'], env, 'not json\n{"jsonrpc":"2.0","id":5,"method":"ping"}\n');
  assert.deepEqual(r.stdout.trim().split('\n').map((l) => JSON.parse(l).id), [null, 5]);
});

test('finds the earlier session, not the one that is asking', () => {
  const { text } = use('search_history', { query: 'walrus queue stall' });
  assert.ok(text.startsWith('1. Fix stalled queue'), text);
  assert.ok(text.indexOf('possibly this conversation') > text.indexOf(SHORT));
  assert.match(text, /message \d/);
  assert.match(use('search_history', { query: 'giraffe port' }).text, /4100/);
  assert.match(use('search_history', { query: 'narwhal' }).text, /agent agent-1/);
  assert.match(use('search_history', { query: 'walrus', project: 'other' }).text, /No matches/);
  assert.match(use('search_history', { query: 'hippopotamus' }).text, /No matches/); // its own past results
});

test('reads short sessions whole, and long ones from any message', () => {
  const short = use('read_session', { session: '1111' }).text;
  assert.match(short, /walrus lock was never released/);
  assert.match(short, /\[result, failed\] boom/);
  const outline = use('read_session', { session: LONG }).text;
  assert.match(outline, /\[1\] question 0\n/);
  assert.match(outline, /\[159\] question 79/);
  assert.ok(!outline.includes('answer 3 '));
  const part = use('read_session', { session: LONG, message: 101 }).text;
  assert.match(part, /\[101\] user[\s\S]*question 50/);
  const next = Number(/Continue with message (\d+)/.exec(part)![1]);
  assert.match(use('read_session', { session: LONG, message: next }).text, new RegExp(`\\[${next}\\]`));
  for (const t of [short, outline, part]) assert.ok(t.length < 21_000);
  assert.match(use('read_session', { session: SHORT, agent: 'agent-1' }).text, /narwhal module/);
  const memory = /session (\S+memory)/.exec(use('search_history', { query: 'giraffe' }).text)![1];
  assert.match(use('read_session', { session: memory }).text, /port 4100/);
});

test('finds sessions by file and lists them', () => {
  assert.match(use('file_history', { path: 'src/queue.ts' }).text, new RegExp(`2026-11-02  edited  ${SHORT}  message 2`));
  assert.match(use('file_history', { path: 'nothing.ts' }).text, /No saved session/);
  const list = use('list_sessions', { project: 'shop', limit: 2 }).text;
  assert.ok(list.startsWith(new Date().toISOString().slice(0, 10)) && list.includes('1 more.'), list);
});

test('hides likely secrets, and explains mistakes', () => {
  for (const r of [use('search_history', { query: 'walrus lock released' }), use('read_session', { session: SHORT, full: true })]) {
    assert.ok(!r.text.includes(KEY.slice(0, 16)), r.text);
    assert.match(r.text, /\[hidden secret\]/);
  }
  assert.deepEqual(use('read_session', { session: 'ffff' }), { text: 'Sessionkeep: no session starts with "ffff"', failed: true });
  assert.equal(use('read_session', { session: SHORT, message: 999 }).failed, true);
  assert.equal(use('search_history', {}).failed, true);
  assert.equal(talk({ id: 1, method: 'tools/call', params: { name: 'constructor' } })[0].error.code, -32602);
});

test('says when the archive is out of date or not there', () => {
  assert.ok(!use('list_sessions').text.includes('not running'));
  const empty = cli(['mcp'], { ...env, SESSIONKEEP_HOME: join(dir, 'none') }, '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_sessions"}}\n');
  assert.match(JSON.parse(empty.stdout).result.content[0].text, /open Sessionkeep once/);
  assert.ok(!existsSync(join(dir, 'none')));
});

test('moves an archive made under the old name, but never while it is in use', () => {
  const user = join(dir, 'user'), support = join(user, 'Library/Application Support');
  const old = join(support, 'Recall'), now = join(support, 'Sessionkeep');
  const { SESSIONKEEP_HOME: _, ...rest } = env;
  const e = { ...rest, HOME: user, SESSIONKEEP_KEY_FILE: join(dir, 'key2') };
  mkdirSync(old, { recursive: true });
  assert.equal(cli(['init'], { ...e, SESSIONKEEP_HOME: old }).status, 0);
  assert.equal(cli(['scan'], { ...e, SESSIONKEEP_HOME: old }).status, 0);
  const vault = readFileSync(join(old, 'vault.json'), 'utf8');
  writeFileSync(join(old, 'writer.lock'), String(process.pid)); // the old app is running
  assert.match(cli(['scan'], e).stderr, /already archiving/);
  assert.match(cli(['search', 'walrus'], e).stdout, /Fix stalled queue/); // still readable where it is
  assert.ok(existsSync(old) && !existsSync(now));
  rmSync(join(old, 'writer.lock'));
  assert.match(cli(['scan'], e).stdout, /3 sessions and 1 memory file protected/);
  assert.ok(!existsSync(old));
  assert.equal(readFileSync(join(now, 'vault.json'), 'utf8'), vault);
  assert.match(cli(['verify'], e).stdout, /0 problems/);
  assert.match(cli(['search', 'walrus'], e).stdout, /Fix stalled queue/);
});
