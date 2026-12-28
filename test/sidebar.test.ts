import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';

// The sidebar with many projects, in the real app. Run "npm run build" first.
const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'sessionkeep-sidebar-'));
const env = { ...process.env, SESSIONKEEP_HOME: join(dir, 'home'), SESSIONKEEP_KEY_FILE: join(dir, 'key'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), SESSIONKEEP_UPDATE_API: 'http://127.0.0.1:9' } as Record<string, string>;
const shots = process.env.SESSIONKEEP_SHOTS;

let app: ElectronApplication | undefined;
after(async () => {
  const child = app?.process();
  await Promise.race([app?.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000).unref())]);
  if (child && child.exitCode === null) child.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

let made = 0;
/** Sessions are numbered from the newest. Each project is a day older than the one before. */
function project(path: string, sessions: number, age: number) {
  const folder = join(dir, 'claude/projects', path.replaceAll('/', '-'));
  mkdirSync(folder, { recursive: true });
  for (let i = 1; i <= sessions; i++) {
    const id = `${String(++made).padStart(8, '0')}-1111-4111-8111-111111111111`;
    writeFileSync(join(folder, `${id}.jsonl`), JSON.stringify({ type: 'user', uuid: id, parentUuid: null, cwd: path, timestamp: new Date(Date.parse('2026-12-20T12:00:00Z') - age * 864e5 - i * 6e4).toISOString(), message: { role: 'user', content: `${path.slice(1).replaceAll('/', ' ')} task ${i}.` } }) + '\n');
  }
  return folder;
}

const launch = async () => {
  app = await _electron.launch({ args: [root], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  return page;
};

test('the sidebar with many projects', { timeout: 120_000 }, async () => {
  assert.ok(existsSync(join(root, 'dist/main.cjs')), 'run "npm run build" first');
  const shop = project('/code/shop', 18, 0);
  mkdirSync(join(shop, 'memory'));
  writeFileSync(join(shop, 'memory/MEMORY.md'), 'Uses pnpm.');
  project('/work/app', 3, 1);
  project('/home/app', 2, 2);
  for (let i = 0; i < 9; i++) project(`/code/old-${i}`, 1, 10 + i);

  let page: Page = await launch();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('button', { name: 'Start protecting sessions' }).click();
  const nav = page.getByTestId('sessions');
  const group = (name: string) => page.getByTestId('sessions').getByRole('region', { name, exact: true });
  const head = (name: string) => group(name).getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}( \\d+)?$`) });
  const tasks = (name: string) => group(name).getByRole('button', { name: /task \d+\./ });
  const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `sidebar-${name}.png`) }); };
  const settled = (what: () => Promise<unknown>, want: unknown) => (async () => {
    for (let n = 0; ; n++) {
      const got = await what();
      if (JSON.stringify(got) === JSON.stringify(want)) return;
      if (n > 50) assert.deepEqual(got, want);
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  const projects = () => page.getByTestId('project').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')));

  // Only the project being read is open, with five sessions and its memory at the end.
  await head('shop').waitFor();
  await settled(() => page.getByTestId('project').count(), 12);
  assert.equal(await nav.locator('section > button[aria-expanded=true]').count(), 1);
  assert.equal(await tasks('shop').count(), 5);
  assert.match(await group('shop').getByRole('button').last().innerText(), /Claude's memory/);
  const recent = () => page.getByTestId('recent').getByRole('button', { name: /task/ });
  const fold = () => page.getByRole('button', { name: 'Recent', exact: true });
  assert.equal(await recent().count(), 5);
  assert.deepEqual((await projects()).slice(0, 3), ['shop', 'app (work)', 'app (home)']);
  await shot('1-start');

  // Show more adds ten at a time, and closing starts again.
  const more = page.getByRole('button', { name: 'Show more from shop' });
  await more.click();
  await settled(() => tasks('shop').count(), 15);
  await more.click();
  await settled(() => tasks('shop').count(), 18);
  assert.equal(await more.count(), 0);
  await head('shop').click();
  await settled(() => tasks('shop').count(), 0);
  await head('shop').click();
  await settled(() => tasks('shop').count(), 5);

  // Opening something inside a project leaves the others alone.
  await head('app (work)').click();
  await tasks('app (work)').first().click();
  await page.getByRole('heading', { name: 'work app task 1.' }).waitFor();
  assert.equal(await tasks('shop').count(), 5);

  // Recent folds away and back.
  await fold().click();
  await settled(() => recent().count(), 0);
  await shot('4-recent-closed');
  await fold().click();
  await settled(() => recent().count(), 5);

  // The arrow keys reach projects too.
  await page.getByLabel('Search all sessions').focus();
  await page.keyboard.press('ArrowDown');
  assert.ok(await page.getByTestId('recent').getByRole('button').first().evaluate((e) => e === document.activeElement));

  // Choosing projects.
  const chooser = page.getByRole('button', { name: /^Choose projects/ });
  await chooser.click();
  await page.getByRole('radio', { name: 'Only the ones I choose' }).check();
  await settled(projects, ['shop']);
  assert.equal(await page.getByTestId('recent').count(), 0); // the same as the only project
  await page.getByLabel('Find a project').fill('home');
  await page.getByRole('checkbox', { name: /app \(home\)/ }).check();
  await page.getByLabel('Find a project').fill('');
  await settled(projects, ['shop', 'app (home)']);
  assert.match(await chooser.innerText(), /2 of 12/);
  await shot('2-choose');
  await page.keyboard.press('Escape');
  await page.getByRole('radio').first().waitFor({ state: 'detached' });

  // Recent follows the choice, and search does not.
  assert.ok(!(await page.getByTestId('recent').innerText()).includes('work app'));
  await page.getByLabel('Search all sessions').fill('work');
  await nav.getByRole('button', { name: /work app task 1\..*app \(work\)/ }).waitFor();
  await page.getByLabel('Search all sessions').fill('');

  // A new project is announced instead of appearing.
  project('/code/brand-new', 1, -1);
  await page.getByRole('button', { name: /^Choose projects: 2 of 13 shown, 1 new/ }).waitFor();
  assert.deepEqual(await projects(), ['shop', 'app (home)']);

  // Everything is remembered.
  await fold().click();
  await settled(() => recent().count(), 0);
  await head('app (home)').click();
  await settled(() => tasks('app (home)').count(), 2);
  await head('shop').click();
  await settled(() => tasks('shop').count(), 0);
  await app!.close();
  page = await launch();
  page.on('pageerror', (e) => errors.push(e.message));
  await head('shop').waitFor();
  await settled(projects, ['shop', 'app (home)']);
  assert.equal(await tasks('app (home)').count(), 2);
  assert.equal(await tasks('shop').count(), 0);
  assert.equal(await fold().getAttribute('aria-expanded'), 'false');
  assert.equal(await recent().count(), 0);
  await page.getByRole('button', { name: /1 new/ }).click();
  await page.getByRole('checkbox', { name: /brand-new New/ }).waitFor();
  await shot('3-new');
  await page.getByRole('radio', { name: 'All projects' }).check();
  await settled(() => page.getByTestId('project').count(), 13);
  assert.deepEqual(errors, []);
});
