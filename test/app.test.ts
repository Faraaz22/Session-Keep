import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';

// Drives the real app against a temporary archive. Run "npm run build" first,
// or set SESSIONKEEP_APP to the program inside a packaged Sessionkeep.app.
const root = join(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'sessionkeep-app-'));
const project = join(dir, 'claude/projects/-code-shop');
const ID = '11111111-1111-4111-8111-111111111111';
const LONG = '22222222-2222-4222-8222-222222222222';
const env = { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, SESSIONKEEP_HOME: join(dir, 'home'), SESSIONKEEP_KEY_FILE: join(dir, 'key'), CLAUDE_CONFIG_DIR: join(dir, 'claude') } as Record<string, string>;
const SECRET = ['sk', 'ant', 'api03-Zx81kLmQ0vRt7Yp2Wn5Bc9Df'].join('-'); // made up
/** A small real PNG: 64 by 40, one colour. */
const PNG = (() => {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(8);
    n.writeUInt32BE(data.length);
    n.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([n.subarray(0, 4), body, n.subarray(4)]);
  };
  const head = Buffer.from([0, 0, 0, 64, 0, 0, 0, 40, 8, 2, 0, 0, 0]);
  const rows = Buffer.concat(Array.from({ length: 40 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(64 * 3, Buffer.from([230, 120, 60]))])));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
})();
const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } };
/** A small real PDF: one page that says "Quarterly plan". */
const PDF = (() => {
  const draw = 'BT /F1 32 Tf 72 700 Td (Quarterly plan) Tj ET';
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${draw.length}>>stream\n${draw}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let s = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const n = s.length; s += `${i + 1} 0 obj${o}endobj\n`; return n; });
  const xref = s.length;
  return Buffer.from(`${s}xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
})();
const pdf = (title: string, data = PDF) => ({ type: 'document', title, source: { type: 'base64', media_type: 'application/pdf', data: data.toString('base64') } });
const shots = process.env.SESSIONKEEP_SHOTS;

// Stands in for GitHub.
const asked: { url?: string; agent?: string; cookie?: string }[] = [];
let latest: object | undefined = { tag_name: 'v99.0.0', body: '- Finds lost socks\n- <img src=x onerror=alert(1)> stays text' };
const github = createServer((q, answer) => {
  asked.push({ url: q.url, agent: q.headers['user-agent'], cookie: q.headers.cookie });
  answer.writeHead(latest ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(latest ?? {}));
});
await new Promise<void>((ready) => void github.listen(0, '127.0.0.1', ready));
env.SESSIONKEEP_UPDATE_API = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
env.SESSIONKEEP_UPDATE_REPO = 'someone/downloads';

let app: ElectronApplication | undefined;
after(async () => {
  // After a failed step the app may still be open, and closing it this way can skip its own clean quit.
  const child = app?.process();
  await Promise.race([app?.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000).unref())]);
  if (child && child.exitCode === null) child.kill('SIGKILL');
  github.close();
  rmSync(dir, { recursive: true, force: true });
});

let clock = Date.parse('2026-12-20T09:00:00Z');
let last: string | null = null;
const line = (type: string, message: object, extra: object = {}) => {
  const uuid = randomUUID();
  const s = JSON.stringify({ type, uuid, parentUuid: last, cwd: '/code/shop', gitBranch: 'main', timestamp: new Date((clock += 30_000)).toISOString(), message, ...extra }) + '\n';
  last = uuid;
  return s;
};
const user = (text: string) => line('user', { role: 'user', content: text });
const reply = (...content: object[]) => line('assistant', { id: randomUUID(), role: 'assistant', content });
const result = (id: string, content: string, extra = {}, is_error = false) => line('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] }, extra);

/** Stands in for Claude Code's own "claude mcp add" and "claude mcp remove". */
function writeClaudeStub() {
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin/claude'), `#!${process.execPath}
const fs = require('node:fs'), path = process.env.CLAUDE_CONFIG_DIR + '/.claude.json';
const saved = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path)) : { mcpServers: {} };
const [, action, name, ...rest] = process.argv.slice(2), cut = rest.indexOf('--');
if (action === 'remove') delete saved.mcpServers[name];
else {
  const env = Object.fromEntries(rest.slice(0, cut).flatMap((v, i, all) => (all[i - 1] === '-e' ? [v.split(/=(.*)/s).slice(0, 2)] : [])));
  saved.mcpServers[name] = { type: 'stdio', command: rest[cut + 1], args: rest.slice(cut + 2), env };
}
fs.writeFileSync(path, JSON.stringify(saved));
`, { mode: 0o755 });
}

function writeSessions() {
  mkdirSync(join(project, ID, 'tool-results'), { recursive: true });
  mkdirSync(join(project, ID, 'subagents'));
  writeFileSync(join(project, `${ID}.jsonl`), [
    user('Checkout fails with a Prisma transaction timeout when two people pay at once. Can you find out why?'),
    reply({ type: 'text', text: `I'll look at how the order is created. The test key is ${SECRET}` }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/code/shop/src/orders.ts' } }),
    result('t1', 'preview only', { toolUseResult: { persistedOutputPath: `/x/${ID}/tool-results/big.txt` } }),
    reply({ type: 'tool_use', id: 't2', name: 'Agent', input: { description: 'Find payment calls', prompt: 'Find payment calls' } }),
    result('t2', 'Payment is called in orders.ts'),
    reply({ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'npm test -- orders' } }),
    result('t3', 'Error: Transaction already closed', {}, true),
    reply({ type: 'tool_use', id: 't5', name: 'Read', input: { file_path: '/code/shop/error.png' } }),
    line('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't5', content: [picture] }] }, { toolUseResult: { file: { base64: PNG } } }),
    reply({ type: 'tool_use', id: 't4', name: 'Edit', input: { file_path: '/code/shop/src/orders.ts', old_string: 'keep\nslow()', new_string: 'keep\nfast()\nmore()' } }),
    result('t4', 'ok'),
    reply({ type: 'tool_use', id: 't6', name: 'Bash', input: { command: "cd src && python3 - <<'E'\np='pay.ts'; s=open(p).read()\nopen(p,'w').write(s.replace('slow','quick'))\nE" } }),
    result('t6', ''),
    reply({ type: 'text', text: '## Cause\n\nThe payment request runs **inside** the transaction, so it holds the lock until `timeout` expires.\n\n```ts\nconst order = await prisma.$transaction((tx) => createOrder(tx));\nawait pay(order); // outside the lock\n```\n\n| Step | Before | After |\n|---|---|---|\n| Lock held | 6.2 s | 40 ms |\n\n<img src=x onerror="document.title=\'hacked\'"> ![tracker](https://example.com/x.png) [Prisma docs](https://www.prisma.io/docs) [bad](javascript:alert(1))' }),
    user(Array.from({ length: 30 }, (_, i) => `pasted log line ${i}`).join('\n')),
    line('user', { role: 'user', content: [picture, { type: 'text', text: 'What does this error screen say?' }] }),
    line('user', { role: 'user', content: [pdf('Quarterly plan.pdf'), pdf('broken.pdf', Buffer.from('not a pdf')), { type: 'document', title: 'customers.csv', source: { type: 'text', media_type: 'text/plain', data: 'name,city\nMarmalade Ltd,Leeds' } }, { type: 'text', text: 'Does the plan match @todo.md?' }] }),
    JSON.stringify({ type: 'attachment', uuid: randomUUID(), parentUuid: last, attachment: { type: 'file', filename: '/code/shop/todo.md', content: { type: 'text', file: { filePath: '/code/shop/todo.md', content: '- ship it' } } } }) + '\n',
    JSON.stringify({ type: 'ai-title', aiTitle: 'Fix checkout timeout' }) + '\n',
  ].join(''));
  writeFileSync(join(project, ID, 'tool-results/big.txt'), 'export async function createOrder() {}\n'.repeat(400) + 'very-last-line');
  last = null;
  writeFileSync(join(project, ID, 'subagents/agent-1.jsonl'), user('Find payment calls') + reply({ type: 'tool_use', id: 'a1', name: 'Write', input: { file_path: '/code/shop/notes/payments.md', content: 'orders.ts' } }) + result('a1', 'ok') + reply({ type: 'text', text: 'Found one in a zebra module.' }));
  writeFileSync(join(project, ID, 'subagents/agent-1.meta.json'), JSON.stringify({ toolUseId: 't2', description: 'Find payment calls' }));
  mkdirSync(join(project, 'memory'));
  writeFileSync(join(project, 'memory/MEMORY.md'), '---\nname: tools\n---\nThe shop uses **pnpm**.');
  last = null;
  writeFileSync(join(project, `${LONG}.jsonl`), Array.from({ length: 200 }, (_, i) => user(`question ${i} ${i === 150 ? 'pineapple' : ''}`)).join('') + JSON.stringify({ type: 'ai-title', aiTitle: 'A long discussion' }) + '\n');
}

const launch = async () => {
  app = await _electron.launch(process.env.SESSIONKEEP_APP ? { executablePath: process.env.SESSIONKEEP_APP, env, colorScheme: null } : { args: [root], env, colorScheme: null });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  return page;
};
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const sees = (page: Page, text: string | RegExp) => page.getByText(text).first().waitFor();

test('the desktop app, from first launch to recovery', { timeout: 240_000 }, async (t) => {
  assert.ok(existsSync(join(root, 'dist/main.cjs')), 'run "npm run build" first');
  writeSessions();
  writeClaudeStub();
  let page = await launch();
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => void (/^https?:/.test(r.url()) && requests.push(r.url())));
  let recovery = '';
  // Each step builds on the one before, so stop at the first failure.
  let failed = false;
  const step = (name: string, run: () => Promise<void>) => failed ? undefined : t.test(name, async () => {
    try {
      await run();
    } catch (e) {
      failed = true;
      await shot(page, 'failed');
      throw e;
    }
  });

  await step('starts protecting in one click', async () => {
    await shot(page, '1-welcome');
    await page.getByRole('button', { name: 'Start protecting sessions' }).click();
    await sees(page, '2 sessions, 1 memory file protected');
  });

  await step('finds a session and opens the matching message', async () => {
    await page.getByLabel('Search all sessions').fill('How did I fix the prisma timeout?');
    await page.getByTestId('sessions').getByRole('button', { name: /Fix checkout timeout.*Prisma/ }).click();
    await sees(page, 'Cause');
    await shot(page, '3-reader');
    assert.equal(await page.title(), 'Sessionkeep');
    assert.equal(await page.locator('main img:not([src^="blob:"])').count(), 0); // nothing from the internet
    assert.equal(await page.getByRole('link').count(), 1);
    assert.equal(await page.locator('.hljs-keyword').count() > 0, true);
  });

  await step('Enter opens the best match, even before the list updates', async () => {
    const box = page.getByLabel('Search all sessions');
    await box.fill('');
    await box.fill('prisma transaction');
    await box.press('Enter');
    await page.getByRole('heading', { name: 'Fix checkout timeout' }).waitFor();
  });

  await step('shows steps, full outputs, file changes, commands and subagents', async () => {
    assert.equal(await page.getByTestId('step').count(), 0); // folded to begin with
    await page.getByTestId('work').first().click();
    const read = page.getByTestId('step').filter({ hasText: 'src/orders.ts' }).filter({ hasText: 'Read' });
    await read.getByRole('button', { expanded: false }).click();
    await read.getByRole('button', { name: 'Show full output' }).click();
    await read.getByText('very-last-line').waitFor({ state: 'attached' });
    await sees(page, 'Failed');
    await shot(page, '4-steps');
    await page.getByRole('tab', { name: /Files changed/ }).click();
    await page.getByTestId('files').getByText('src/orders.ts').click();
    await sees(page, '+2');
    await sees(page, /fast\(\)/);
    await page.getByTestId('files').getByText('src/pay.ts').click();
    await sees(page, 'Changed by this command');
    await sees(page, /replace\('slow','quick'\)/);
    await page.getByTestId('files').getByText('notes/payments.md').click();
    await sees(page, 'From a subagent');
    await shot(page, '4-files');
    await page.getByRole('tab', { name: /Commands/ }).click();
    await page.getByLabel('Failed only').check();
    await page.getByTestId('commands').getByText('npm test -- orders').first().click();
    await shot(page, '4-commands');
    await page.getByRole('button', { name: 'See the output' }).click();
    await sees(page, 'Error: Transaction already closed');
    await page.getByTestId('step').filter({ hasText: 'Agent' }).getByRole('button', { expanded: false }).click();
    await page.getByRole('button', { name: 'Read subagent conversation' }).click();
    await sees(page, /zebra module/);
  });

  await step('shows images from the archive, and opens them full size', async () => {
    await page.getByTestId('sessions').getByRole('button', { name: /Fix checkout timeout/ }).click();
    const loaded = (img: ReturnType<Page['locator']>) => img.evaluate((e: HTMLImageElement) => e.decode().then(() => [e.naturalWidth, e.naturalHeight]));
    const pasted = page.getByTestId('turn').filter({ hasText: 'What does this error screen say?' }).getByTestId('picture');
    assert.deepEqual(await loaded(pasted.locator('img')), [64, 40]);
    await pasted.click();
    assert.deepEqual(await loaded(page.locator('dialog img')), [64, 40]);
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
    await shot(page, '4-images');
    const work = page.getByTestId('work').first();
    await sees(page, '1 image');
    await work.click();
    const read = page.getByTestId('step').filter({ hasText: 'error.png' });
    await read.getByRole('button', { expanded: false }).click();
    assert.deepEqual(await loaded(read.getByTestId('picture').locator('img')), [64, 40]);
    await shot(page, '4-image-step');
  });

  await step('opens and saves attached files', async () => {
    await page.getByLabel('Search all sessions').fill('marmalade');
    await page.getByTestId('sessions').getByRole('button', { name: /Fix checkout timeout/ }).click();
    const turn = page.getByTestId('turn').filter({ hasText: 'Does the plan match' });
    const file = (name: string) => turn.getByTestId('attachment').filter({ hasText: name });
    await file('todo.md').waitFor();
    assert.equal(await turn.getByTestId('attachment').count(), 4);
    await shot(page, '4-attachments');
    await file('customers.csv').getByRole('button', { name: /customers/ }).first().click();
    await page.locator('dialog').getByText('Marmalade Ltd,Leeds').waitFor();
    await shot(page, '4-attached-text');
    await page.getByRole('button', { name: 'Close file' }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });

    const opening = app!.waitForEvent('window');
    await file('Quarterly').getByTitle('Open Quarterly plan.pdf').click();
    const viewer = await opening;
    // The viewer draws the page itself, so look at the window's pixels: the words are dark on a white page.
    const look = () => app!.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'Quarterly plan.pdf')!;
      // Fails until the window has drawn its first frame.
      const image = await w.webContents.capturePage().catch((e: Error) => { if (!/display surface not available/.test(e.message)) throw e; });
      if (!image) return { white: 0, dark: 0, png: '' };
      const pixels = image.toBitmap();
      let white = 0, dark = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const sum = pixels[i]! + pixels[i + 1]! + pixels[i + 2]!;
        if (sum > 760) white++;
        else if (sum < 60) dark++;
      }
      return { white: white / (pixels.length / 4), dark, png: image.toPNG().toString('base64') };
    });
    let seen = await look();
    for (let i = 0; i < 100 && !(seen.white > 0.2 && seen.dark > 200); i++) {
      await new Promise((r) => setTimeout(r, 150));
      seen = await look();
    }
    if (shots) writeFileSync(join(shots, '4-pdf.png'), Buffer.from(seen.png, 'base64'));
    assert.ok(seen.white > 0.2 && seen.dark > 200, `white ${seen.white}, dark ${seen.dark}`);
    assert.equal(await viewer.evaluate(() => 'bridge' in globalThis), false);
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'Quarterly plan.pdf')!.close());

    await file('broken').getByTitle('Open broken.pdf').click();
    await sees(page, /This PDF is damaged/);
    const saveTo = (filePath: string) => app!.evaluate(({ dialog }, p) => {
      dialog.showSaveDialog = (async (_w: unknown, o: { defaultPath: string }) => ((globalThis as { offered?: string }).offered = o.defaultPath, { canceled: !p, filePath: p })) as never;
    }, filePath);
    await saveTo('');
    await file('Quarterly').getByRole('button', { name: 'Save Quarterly plan.pdf' }).click();
    await saveTo(join(dir, 'saved.pdf'));
    assert.equal(await page.getByText('Saved.').count(), 0);
    await file('Quarterly').getByRole('button', { name: 'Save Quarterly plan.pdf' }).click();
    await sees(page, 'Saved.');
    assert.match(await app!.evaluate(() => (globalThis as { offered?: string }).offered!), /Downloads\/Quarterly plan\.pdf$/);
    assert.ok(readFileSync(join(dir, 'saved.pdf')).equals(PDF));
  });

  await step('jumps deep into a long session and finds text in it', async () => {
    await page.getByLabel('Search all sessions').fill('pineapple');
    await page.getByTestId('sessions').getByRole('button', { name: /A long discussion/ }).click();
    const target = page.locator('#m151');
    await target.waitFor();
    const visible = () => target.evaluate((e) => {
      const a = e.getBoundingClientRect(), b = e.closest('[data-testid=conversation]')!.getBoundingClientRect();
      return a.top >= b.top - 2 && a.bottom <= b.bottom + 2;
    });
    // The page centres the message a moment after showing it.
    await target.evaluate(async (e) => {
      for (let last = NaN, same = 0; same < 10; ) {
        await new Promise(requestAnimationFrame);
        const at = e.getBoundingClientRect().top;
        same = at === last ? same + 1 : 0;
        last = at;
      }
    });
    assert.ok(await visible());
    const top = await target.evaluate((e) => e.getBoundingClientRect().top);
    await page.getByRole('button', { name: 'Show earlier' }).evaluate((b: HTMLElement) => b.click());
    await page.locator('#m25').waitFor({ state: 'attached' });
    assert.ok(Math.abs((await target.evaluate((e) => e.getBoundingClientRect().top)) - top) < 60, 'the page jumped');
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    await page.getByLabel('Find in this session').fill('question 19');
    await sees(page, '1 of 11');
    await page.locator('#m20').waitFor();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.locator('#m191').waitFor();
  });

  await step('shows memory files with their older versions', async () => {
    await page.getByLabel('Search all sessions').fill('');
    await page.getByTestId('sessions').getByRole('button', { name: /Claude's memory/ }).click();
    await sees(page, /The shop uses/);
    writeFileSync(join(project, 'memory/MEMORY.md'), 'The shop moved to bun.');
    await sees(page, 'The shop moved to bun.');
    await shot(page, '4-memory');
    await page.getByLabel('Version of MEMORY.md').selectOption({ index: 1 });
    await sees(page, /The shop uses/);
    await page.getByLabel('Search all sessions').fill('bun');
    await page.getByTestId('sessions').getByRole('button', { name: /Claude's memory/ }).waitFor();
    await page.getByLabel('Search all sessions').fill('');
    await page.getByTestId('sessions').getByRole('button', { name: /A long discussion/ }).click();
    await sees(page, 'question 0');
  });

  await step('shows new messages live, and keeps deleted sessions', async () => {
    const began = Date.now();
    appendFileSync(join(project, `${LONG}.jsonl`), user('a brand new message'));
    const later = page.getByRole('button', { name: /Show later/ });
    if (await later.count()) await later.click();
    await page.getByTestId('conversation').getByText('a brand new message').waitFor({ state: 'attached' });
    t.diagnostic(`shown after ${Date.now() - began} ms`);
    rmSync(join(project, `${ID}.jsonl`));
    await page.getByLabel('Search all sessions').fill('');
    await page.getByTestId('sessions').getByRole('button', { name: /Fix checkout timeout.*Only in Sessionkeep/ }).click();
    await page.getByTitle(/This is your saved copy/).waitFor();
  });

  await step('hides steps and the sidebar, and folds long messages', async () => {
    await page.getByRole('button', { name: 'Show all 30 lines' }).click();
    await page.getByRole('button', { name: 'Show less' }).click();
    await page.getByRole('button', { name: 'Show all steps' }).click();
    await page.getByTestId('step').first().waitFor();
    await page.getByRole('button', { name: 'Hide steps' }).click();
    await page.getByTestId('step').first().waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Hide sidebar' }).click();
    assert.ok(!(await page.getByTestId('sessions').isVisible()));
    await shot(page, '5-wide');
    await page.getByRole('button', { name: 'Show sidebar' }).click();
  });

  await step('changes and remembers colours', async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Appearance' }).click();
    await page.getByRole('radio', { name: 'plum' }).click();
    await page.locator('html[data-theme=plum]').waitFor();
    await page.getByLabel('Light or dark').selectOption('dark');
    await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
    await shot(page, '5-plum');
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'home/app/appearance.json'), 'utf8')), { theme: 'plum', mode: 'dark' });
    await page.getByRole('radio', { name: 'petrol' }).click();
    await page.getByLabel('Light or dark').selectOption('light');
    await page.getByRole('button', { name: 'Close settings' }).click();
  });

  await step('shares the chat as a web page, without the secrets', async () => {
    const path = join(dir, 'shared.html');
    const answer = (r: object) => app!.evaluate(({ dialog }, x) => {
      dialog.showSaveDialog = (async (_w: unknown, o: { defaultPath: string }) => ((globalThis as { offered?: string }).offered = o.defaultPath, x)) as never;
    }, r);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await shot(page, '5-share');
    await answer({ canceled: true, filePath: '' });
    await page.getByRole('button', { name: 'Save web page…' }).click();
    await page.getByRole('button', { name: 'Save web page…', disabled: false }).waitFor();
    assert.ok(!existsSync(path));
    await answer({ canceled: false, filePath: path });
    await page.getByRole('button', { name: 'Save web page…' }).click();
    await sees(page, /Saved as .*shared\.html/);
    assert.match(await app!.evaluate(() => (globalThis as { offered?: string }).offered!), /Fix checkout timeout\.html$/);
    const html = readFileSync(path, 'utf8');
    assert.ok(html.includes('The test key is [hidden secret]') && html.includes('hljs-keyword') && html.includes('Attached, not included: Quarterly plan.pdf'));
    assert.ok(!html.includes(SECRET) && !html.includes('Marmalade') && !html.includes('Transaction already closed'));
    if (shots) writeFileSync(join(shots, 'shared.html'), html);
  });

  await step('restores to a folder and back to Claude Code, and exports', async () => {
    const choose = (path: string) => app!.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never;
    }, path);
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await choose(join(dir, 'restored'));
    await page.getByRole('button', { name: 'Copy to a folder…' }).click();
    await sees(page, /CLAUDE_CONFIG_DIR=.*claude --resume 11111111/);
    assert.ok(existsSync(join(dir, 'restored/projects/-code-shop', `${ID}.jsonl`)));
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await shot(page, '5-restore');
    await page.getByRole('button', { name: 'Restore to Claude Code' }).click();
    await sees(page, /Restored 1 file\./);
    assert.ok(existsSync(join(project, `${ID}.jsonl`)));
    await page.getByTitle(/This is your saved copy/).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Archive' }).click();
    await choose(join(process.env.HOME!, '.claude'));
    await page.getByRole('button', { name: 'Export…' }).click();
    await sees(page, /own folder/);
    await choose(join(dir, 'export'));
    await page.getByRole('button', { name: 'Export…' }).click();
    await sees(page, /Exported 6 files/);
    await page.getByRole('button', { name: 'Check now' }).click();
    await sees(page, '7 files checked, all intact.');
    await page.getByRole('button', { name: 'Create key' }).click();
    recovery = await page.getByTestId('recovery-key').innerText();
    assert.match(recovery, /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
    await page.getByRole('checkbox', { name: /saved my recovery key/ }).check();
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'Replace…' }).waitFor();
    await shot(page, '5-archive');
  });

  await step('connects Claude, which can then search by itself', async () => {
    await page.getByRole('tab', { name: 'Connect Claude' }).click();
    await sees(page, 'Not connected.');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await sees(page, /Start a new Claude Code session/);
    await shot(page, '5-connect');
    const { mcpServers } = JSON.parse(readFileSync(join(dir, 'claude/.claude.json'), 'utf8'));
    const { command, args, env: extra } = mcpServers.sessionkeep;
    // Start exactly what Claude Code would, and nothing else from this test's settings.
    const ask = (name: string, input: object) => {
      const r = spawnSync(command, args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME!, ...extra }, input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } })}\n` });
      assert.equal(r.stderr, '');
      return JSON.parse(r.stdout).result.content[0].text as string;
    };
    assert.match(ask('search_history', { query: 'prisma transaction' }), /Fix checkout timeout/);
    const read = ask('read_session', { session: '11111111' });
    assert.match(read, /The test key is \[hidden secret\]/);
    assert.ok(!read.includes(SECRET));
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await sees(page, /^Disconnected/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'claude/.claude.json'), 'utf8')).mcpServers, {});
  });

  await step('tells the user about a new version, and nothing leaves otherwise', async () => {
    assert.deepEqual(asked, [{ url: '/repos/someone/downloads/releases/latest', agent: 'Sessionkeep', cookie: undefined }]);
    await page.getByRole('button', { name: 'Version 99.0.0 is available' }).click();
    await sees(page, 'Finds lost socks');
    assert.equal(await page.locator('main script, main img').count(), 0); // notes are plain text
    const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    assert.equal(await page.getByTestId('version').innerText(), `Version ${version}`);
    await shot(page, '5-updates');
    await app!.evaluate(({ shell }) => {
      shell.openExternal = async (url) => void ((globalThis as { opened?: string }).opened = url);
    });
    await page.getByRole('button', { name: 'Download', exact: true }).click();
    assert.equal(await app!.evaluate(() => (globalThis as { opened?: string }).opened), 'https://github.com/someone/downloads/releases/latest');
    await page.getByRole('button', { name: 'Support Sessionkeep' }).click();
    assert.equal(await app!.evaluate(() => (globalThis as { opened?: string }).opened), 'https://github.com/sponsors/Faraaz22?frequency=one-time');
    latest = { tag_name: `v${version}` }; // for the next start
  });

  await step('finds a secret, shows it on request and removes it', async () => {
    await page.getByRole('tab', { name: 'Secrets' }).click();
    await page.getByRole('button', { name: 'Look for secrets' }).click();
    const list = page.getByTestId('secrets');
    await list.getByText('Anthropic key').waitFor();
    assert.ok(!(await page.locator('body').innerText()).includes(SECRET));
    await list.getByRole('button', { name: 'Show' }).click();
    await list.getByText(SECRET).waitFor();
    await list.getByRole('button', { name: 'Hide' }).click();
    await list.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Remove 1 selected…' }).click();
    await shot(page, '5-secrets');
    await page.getByRole('button', { name: 'Remove for good' }).click();
    await sees(page, /Removed 1 secret from Sessionkeep/);
    const saved = () => spawnSync(process.execPath, [join(root, 'src/cli.ts'), 'show', '1111', '--full'], { env, encoding: 'utf8' }).stdout;
    assert.ok(!saved().includes(SECRET) && saved().includes('[removed secret]'));
    assert.ok(readFileSync(join(project, `${ID}.jsonl`), 'utf8').includes(SECRET)); // Claude's file is never changed
  });

  await step('keeps archiving with the window closed', async () => {
    await page.close();
    appendFileSync(join(project, `${LONG}.jsonl`), user('written while closed'));
    await new Promise((r) => setTimeout(r, 2500));
    const out = spawnSync(process.execPath, [join(root, 'src/cli.ts'), 'show', '2222'], { env, encoding: 'utf8' });
    assert.match(out.stdout, /written while closed/);
    const opened = app!.waitForEvent('window');
    await app!.evaluate(({ app }) => void app.emit('activate'));
    page = await opened;
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await sees(page, '2 sessions, 1 memory file protected');
  });

  await step('deletes a session for good, until it is allowed again', async () => {
    const row = page.getByTestId('sessions').getByRole('button', { name: /A long discussion/ });
    await row.click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await shot(page, '5-delete');
    await page.getByRole('button', { name: 'Delete session' }).click();
    await row.waitFor({ state: 'detached' });
    await page.getByRole('heading', { name: 'Fix checkout timeout' }).waitFor();
    appendFileSync(join(project, `${LONG}.jsonl`), user('after deletion'));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await row.count(), 0);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Archive' }).click();
    await page.getByRole('button', { name: 'Allow again' }).click();
    appendFileSync(join(project, `${LONG}.jsonl`), user('allowed'));
    await row.waitFor();
  });

  await step('says so when the archiver dies, then recovers', async () => {
    const pid = readFileSync(join(dir, 'home/writer.lock'), 'utf8');
    process.kill(Number(pid), 'SIGKILL');
    await sees(page, 'New messages are not being saved');
    await sees(page, '2 sessions, 1 memory file protected');
  });

  await step('quits cleanly, and leaves no readable text behind', async () => {
    await app!.close();
    app = undefined;
    assert.ok(!existsSync(join(dir, 'home/writer.lock')));
    for (const f of readdirSync(join(dir, 'home'), { recursive: true, withFileTypes: true }))
      if (f.isFile()) assert.ok(!/pineapple|zebra|checkout|api03/i.test(readFileSync(join(f.parentPath, f.name)).toString('latin1')), f.name);
  });

  await step('unlocks with the recovery key when the key is missing', async () => {
    rmSync(join(dir, 'key'));
    writeFileSync(join(dir, 'home/index/index.db'), 'not a usable index'); // must rebuild by itself
    page = await launch();
    await sees(page, 'Your archive is locked');
    await page.getByLabel('Recovery key').fill('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA');
    await page.getByRole('button', { name: 'Unlock archive' }).click();
    await sees(page, 'That recovery key does not open this archive.');
    await page.getByLabel('Recovery key').fill(recovery);
    await page.getByRole('button', { name: 'Unlock archive' }).click();
    await sees(page, '2 sessions, 1 memory file protected');
    assert.equal(asked.length, 2); // once per start
    assert.equal(await page.getByRole('button', { name: /is available/ }).count(), 0);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'petrol');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.getByTestId('sessions').getByRole('button', { name: /Fix checkout timeout/ }).click();
    await sees(page, 'Cause');
    await shot(page, '6-dark');
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
});
