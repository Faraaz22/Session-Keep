// Turns a session into one web page that opens in any browser. Only the chat goes in: no steps, outputs or attachments.
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import type { Block, Conversation, Message } from '../src/parse.ts';
import { secretHider } from '../src/secrets.ts';

/** Commands typed in Claude Code, and notes it adds, are saved as messages that start with one of these tags. */
const NOISE = /<(local-command-caveat|local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|command-message|task-notification)>[\s\S]*?<\/\1>/g;
const typed = (text: string) => (/^\s*<(local-command|bash|command|task)-/.test(text)
  ? text.replace(NOISE, '').replace(/<\/?(command-name|command-args|bash-input)>/g, ' ').replace(/\s+/g, ' ') : text).trim();

const attachments = (b: Block) => [...(b.files ?? []).map((f) => f.name), ...(b.images ?? []).map(() => 'image')];

type Entry = { mine: boolean; time?: string; texts: string[]; attached: string[] };
function chatOf(messages: Message[]): Entry[] {
  const chat: Entry[] = [];
  for (const m of messages) {
    if (m.alternate || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const mine = m.role === 'user';
    const texts = m.blocks.filter((b) => b.kind === 'text').map((b) => (mine ? typed(b.text) : b.text)).filter(Boolean);
    const attached = mine ? m.blocks.flatMap(attachments) : [];
    if (!texts.length && !attached.length) continue;
    const last = chat.at(-1);
    // Claude often says something between steps. Without the steps, that reads as one reply.
    if (last && !mine && !last.mine) last.texts.push(...texts);
    else chat.push({ mine, time: m.time, texts, attached });
  }
  return chat;
}

const STYLE = `
:root { color-scheme: light dark; --paper: #fcfdfd; --ink: #1d2427; --soft: #5d696e; --line: #dbe1e3; --mine: #e3edf0; --raised: #f1f4f5; --accent: #17667a; --key: #9b2f78; --text: #26703f; --number: #2d5fae; }
@media (prefers-color-scheme: dark) { :root { --paper: #1b1e21; --ink: #e6eaec; --soft: #a3adb2; --line: #363d41; --mine: #263a41; --raised: #262b2e; --accent: #7cc4d6; --key: #e39ccb; --text: #97d3a5; --number: #9dbff0; } }
body { margin: 0; background: var(--paper); color: var(--ink); font: 15px/1.55 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; overflow-wrap: anywhere; }
main { max-width: 760px; margin: 0 auto; padding: 32px 20px 48px; }
h1.title { font-size: 24px; line-height: 1.25; margin: 0 0 4px; }
.soft, time { color: var(--soft); font-size: 13px; }
article { margin-top: 22px; }
article.mine { background: var(--mine); border-radius: 8px; padding: 10px 14px; }
article > header { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; font-weight: 600; }
time { font-weight: 400; }
.plain { white-space: pre-wrap; margin: 4px 0 0; }
.reply > * { margin: 0.6em 0; }
.reply :is(h1, h2, h3, h4) { font-size: 16px; line-height: 1.3; margin-top: 1.2em; }
.reply blockquote { border-left: 2px solid var(--line); padding-left: 1em; color: var(--soft); }
.reply table { display: block; overflow-x: auto; border-collapse: collapse; }
.reply :is(th, td) { border-bottom: 1px solid var(--line); padding: 4px 16px 4px 0; text-align: left; vertical-align: top; }
code { font: 0.88em ui-monospace, Menlo, Consolas, monospace; background: var(--raised); border-radius: 4px; padding: 0.1em 0.35em; }
pre { background: var(--raised); border-radius: 6px; padding: 10px 12px; overflow-x: auto; }
pre code { background: none; padding: 0; overflow-wrap: normal; }
a { color: var(--accent); }
footer { margin-top: 36px; border-top: 1px solid var(--line); padding-top: 10px; }
.hljs-comment, .hljs-quote { color: var(--soft); }
.hljs-keyword, .hljs-selector-tag, .hljs-built_in, .hljs-name { color: var(--key); }
.hljs-string, .hljs-attr, .hljs-addition { color: var(--text); }
.hljs-number, .hljs-literal, .hljs-type, .hljs-title { color: var(--number); }
`;

const reply = (text: string, key: number) => h(Markdown, {
  key, children: text, remarkPlugins: [remarkGfm], rehypePlugins: [[rehypeHighlight, { detect: false }]],
  components: {
    a: ({ href, children }) => (/^https?:/.test(href ?? '') ? h('a', { href, rel: 'noopener noreferrer' }, children) : h('span', null, children)),
    img: ({ alt }) => h('span', { className: 'soft' }, `[image${alt ? `: ${alt}` : ''}]`),
  },
});
const date = (iso: string | undefined, how: Intl.DateTimeFormatOptions): ReactNode => iso && new Date(iso).toLocaleString('en-GB', how);

/** `saved` is every file of the session. A password is often recognisable in one place only, such as a config file, and then repeated in the chat. */
export function sharePage(c: Conversation, saved: Iterable<Iterable<Buffer>>): { title: string; html: string } {
  const chat = chatOf(c.messages);
  if (!chat.length) throw new Error('this session has no chat to share');
  const hide = secretHider([...saved, ...[c.title ?? '', ...chat.flatMap((e) => [...e.texts, ...e.attached])].map((t) => [Buffer.from(t)])]);
  const title = hide(c.title ?? 'Untitled session');
  const page = h('html', { lang: 'en' },
    h('head', null,
      h('meta', { charSet: 'utf-8' }),
      h('meta', { httpEquiv: 'Content-Security-Policy', content: "default-src 'none'; style-src 'unsafe-inline'" }),
      h('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }),
      h('meta', { name: 'referrer', content: 'no-referrer' }),
      h('title', null, title),
      h('style', { dangerouslySetInnerHTML: { __html: STYLE } })),
    h('body', null, h('main', null,
      h('h1', { className: 'title' }, title),
      h('div', { className: 'soft' }, 'A conversation with Claude Code', c.start && ', ', date(c.start, { dateStyle: 'long' })),
      chat.map((e, i) => h('article', { key: i, className: e.mine ? 'mine' : undefined },
        h('header', null, e.mine ? 'User' : 'Claude', e.time && h('time', { dateTime: e.time }, date(e.time, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))),
        e.mine ? e.texts.map((t, n) => h('p', { key: n, className: 'plain' }, hide(t))) : h('div', { className: 'reply' }, e.texts.map((t, n) => reply(hide(t), n))),
        e.attached.length > 0 && h('div', { className: 'soft' }, `Attached, not included: ${e.attached.map(hide).join(', ')}`))),
      h('footer', { className: 'soft' }, 'Saved with Sessionkeep. Only the chat is included, and likely passwords and keys were hidden.'))));
  return { title, html: `<!doctype html>\n${renderToStaticMarkup(page)}\n` };
}
