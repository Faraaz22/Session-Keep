import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

// In its own file because it is slow: test files run at the same time.
const CLI = join(import.meta.dirname, '../src/cli.ts');
const ID = '11111111-1111-4111-8111-111111111111';
const dir = mkdtempSync(join(tmpdir(), 'sessionkeep-watch-'));
const project = join(dir, 'claude/projects/-code-app');
mkdirSync(project, { recursive: true });
after(() => rmSync(dir, { recursive: true, force: true }));

const env = () => ({ ...process.env, SESSIONKEEP_HOME: join(dir, 'home'), SESSIONKEEP_KEY_FILE: join(dir, 'key'), CLAUDE_CONFIG_DIR: join(dir, 'claude') });
// "show" prints the whole session, which outgrows the default 1 MB limit.
const cli = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env: env(), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const user = (text: string) => JSON.stringify({ type: 'user', uuid: randomUUID(), parentUuid: null, sessionId: ID, message: { role: 'user', content: text } }) + '\n';

test('the watcher saves within 10 seconds and loses nothing when killed', { timeout: 120_000 }, async () => {
  cli(['init']);
  const path = join(project, `${ID}.jsonl`);
  writeFileSync(path, '');
  let slowest = 0;
  let child: ChildProcess | undefined;
  try {
    for (let round = 0; round < 6; round++) {
      child = spawn(process.execPath, [CLI, 'watch'], { env: env(), stdio: 'ignore' });
      const done = new Promise((r) => child!.once('exit', r));
      await sleep(1500);
      const marker = `marker${round}`;
      appendFileSync(path, user(marker));
      const began = Date.now();
      while (!cli(['show', ID]).stdout.includes(marker)) {
        assert.ok(Date.now() - began < 10_000, 'took longer than 10 seconds');
        await sleep(100);
      }
      slowest = Math.max(slowest, Date.now() - began);
      // Keep writing, and stop it by force at a different moment each time.
      const until = Date.now() + 1000 + round * 137;
      while (Date.now() < until) {
        appendFileSync(path, user(randomBytes(20_000).toString('hex')));
        await sleep(20);
      }
      child.kill('SIGKILL');
      await done;
      assert.equal(cli(['verify']).status, 0);
    }
  } finally {
    child?.kill('SIGKILL');
  }
  assert.equal(cli(['scan']).status, 0);
  assert.equal(cli(['verify']).status, 0);
  cli(['export', '--to', join(dir, 'out')]);
  assert.deepEqual(readFileSync(join(dir, 'out/projects/-code-app', `${ID}.jsonl`)), readFileSync(path));
  console.log(`slowest save: ${slowest} ms`);
});
