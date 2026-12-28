import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import type { SessionView, Turn, ViewBlock, ViewMessage } from '../api.ts';
import { Copy, IconButton, Tabs, tone, toolName, toolTone } from './bits.tsx';
import { Commands, FilesChanged } from './Evidence.tsx';
import { errorText, plural, bridge, when } from './bridge.ts';
import { Attached } from './Attached.tsx';

const PAGE = 120;
type Where = { session: string; agent?: string; cwd?: string };

function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  return (
    <div className="group/code relative">
      <pre ref={ref} className="code rounded bg-raised px-2.5 py-1.5">{children}</pre>
      <Copy text={() => ref.current?.textContent ?? ''} className="absolute top-1 right-1 bg-raised opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100" />
    </div>
  );
}

/** Links only open when clicked, and images are never fetched, so reading stays offline. */
const Prose = memo(({ text }: { text: string }) => (
  <div className="text">
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[[rehypeHighlight, { detect: false }]]}
      components={{
        pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
        a: ({ href, children }) => /^https?:/.test(href ?? '')
          ? <a href={href} title={href} className="text-accent underline underline-offset-2" onClick={(e) => { e.preventDefault(); void bridge.openLink(href!); }}>{children}</a>
          : <span title={href}>{children}</span>,
        img: ({ alt }) => <span className="text-soft">[image{alt ? `: ${alt}` : ''}]</span>,
      }}
    >{text}</Markdown>
  </div>
));

function Output({ block, where, label }: { block: ViewBlock; where: Where; label: string }) {
  const [full, setFull] = useState<{ text: string; cut: boolean }>();
  const [error, setError] = useState('');
  const load = () => bridge.call('block', where.session, where.agent, block.line, block.part);
  if (!block.text || (block.images && /^(\[image\]\s*)+$/.test(block.text))) return null; // shown as pictures instead
  return (
    <div>
      <div className="flex items-center justify-between text-[11px] text-soft">
        <span>{label}</span>
        <Copy text={async () => (block.clipped ? (await load()).text : block.text)} />
      </div>
      <pre className={`code max-h-80 rounded bg-raised px-2.5 py-1.5 whitespace-pre-wrap ${block.isError ? 'text-alert' : ''}`}>{full?.text ?? block.text}</pre>
      {block.clipped && !full && <button className="text-[12px] text-accent hover:underline" onClick={() => load().then(setFull, (e) => setError(errorText(e)))}>Show full output</button>}
      {full?.cut && <p className="text-[12px] text-soft">This output is very long, so only the first part is shown. Export to get all of it.</p>}
      {error && <p className="text-[12px] text-alert">{error}</p>}
    </div>
  );
}

type Step = { seq: number; name: string; call?: ViewBlock; result?: ViewBlock; thinking?: ViewBlock };
type Segment =
  | { type: 'message'; id: string; message: ViewMessage; blocks: ViewBlock[] }
  | { type: 'steps'; id: string; steps: Step[] };

/** Joins each tool call with its result, and neighbouring calls into one run. */
function arrange(messages: ViewMessage[]): { segments: Segment[]; shownAt: Map<number, number> } {
  const calls = new Map<string, number>();
  const results = new Map<string, ViewBlock>();
  for (const m of messages) for (const b of m.blocks) if (b.kind === 'tool_call' && b.toolUseId) calls.set(b.toolUseId, m.seq);
  const shownAt = new Map<number, number>();
  for (const m of messages)
    for (const b of m.blocks)
      if (b.kind === 'tool_result' && b.toolUseId && calls.has(b.toolUseId)) {
        results.set(b.toolUseId, b);
        if (!shownAt.has(m.seq)) shownAt.set(m.seq, calls.get(b.toolUseId)!);
      }
  const segments: Segment[] = [];
  const step = (s: Step, id: string) => {
    const last = segments.at(-1);
    if (last?.type === 'steps') last.steps.push(s);
    else segments.push({ type: 'steps', id, steps: [s] });
  };
  for (const m of messages) {
    let current: Extract<Segment, { type: 'message' }> | undefined;
    for (const b of m.blocks) {
      const id = `${m.seq}-${b.line}-${b.part}`;
      const inline = m.role === 'assistant' || m.role === 'tool' || m.role === 'user';
      if (inline && b.kind === 'tool_result' && b.toolUseId && results.get(b.toolUseId) === b) continue;
      if (inline && b.kind === 'tool_call') step({ seq: m.seq, name: b.tool ?? 'Tool', call: b, result: results.get(b.toolUseId ?? '') }, id);
      else if (inline && b.kind === 'tool_result') step({ seq: m.seq, name: b.tool ?? 'Tool result', result: b }, id);
      else if (inline && b.kind === 'thinking') step({ seq: m.seq, name: 'Thinking', thinking: b }, id);
      else if (current && segments.at(-1) === current) current.blocks.push(b);
      else segments.push((current = { type: 'message', id, message: m, blocks: [b] }));
    }
  }
  return { segments, shownAt };
}

const LEAD = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'prompt'];
/** The one part of a call worth seeing at a glance, with paths shortened to the project. */
function gist(s: Step, cwd?: string): string {
  const text = s.call?.text ?? s.thinking?.text ?? s.result?.text ?? '';
  const rows = text.split('\n');
  const row = s.call ? LEAD.map((k) => rows.find((r) => r.startsWith(`${k}: `))?.slice(k.length + 2)).find(Boolean) ?? rows[0]! : rows[0]!;
  return cwd ? row.replaceAll(`${cwd}/`, '') : row;
}

const Chevron = ({ open }: { open: boolean }) => (
  <svg aria-hidden viewBox="0 0 8 8" className={`size-2 shrink-0 text-soft transition-transform duration-100 ${open ? 'rotate-90' : ''}`}><path d="M2 .8 5.6 4 2 7.2" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
);

function StepRow({ s, where, agent, openAgent, aimed }: { s: Step; where: Where; agent?: SessionView['subagents'][number]; openAgent: (id: string) => void; aimed: boolean }) {
  const [open, setOpen] = useState(aimed);
  useEffect(() => { if (aimed) setOpen(true); }, [aimed]);
  return (
    <div data-testid="step" id={`m${s.seq}`} className={aimed ? 'landed' : ''}>
      <button aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-5 w-full items-center gap-1.5 rounded px-1 text-left text-[12px] hover:bg-raised">
        <Chevron open={open} />
        <span className="chip" style={toolTone(s.name)}>{toolName(s.name)}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-soft">{gist(s, where.cwd)}</span>
        {s.result?.isError && <span className="shrink-0 text-alert">Failed</span>}
      </button>
      {open && (
        <div className="space-y-1.5 py-1 pr-1 pl-[18px]">
          {s.thinking && <Output block={s.thinking} where={where} label="Thinking" />}
          {s.call && <Output block={s.call} where={where} label="Input" />}
          {s.result && <Output block={s.result} where={where} label={s.result.outputFile ? 'Output (saved in its own file)' : 'Output'} />}
          <Attached blocks={[s.result]} session={where.session} agent={where.agent} />
          {agent && <button className="btn" onClick={() => openAgent(agent.id)}>Read subagent conversation</button>}
        </div>
      )}
    </div>
  );
}

const minutes = (from?: string, to?: string) => {
  if (!from || !to) return '';
  const s = Math.round((Date.parse(to) - Date.parse(from)) / 1000);
  return s < 60 ? `${Math.max(s, 1)}s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};

/** How Claude got to the answer. Folded, because the answer is usually what you came for. */
function Work({ segments, took, where, subagents, openAgent, aim, all, session }: {
  segments: Segment[]; took: string; where: Where; subagents: SessionView['subagents']; openAgent: (id: string) => void; aim?: number; all: boolean; session: string;
}) {
  const holdsAim = segments.some((s) => (s.type === 'steps' ? s.steps.some((x) => x.seq === aim) : s.message.seq === aim));
  const [open, setOpen] = useState(all || holdsAim);
  useEffect(() => setOpen(all), [all]);
  useEffect(() => { if (holdsAim) setOpen(true); }, [holdsAim, aim]);
  if (!segments.length) return null;
  const steps = segments.flatMap((s) => (s.type === 'steps' ? s.steps : []));
  const notes = segments.length - segments.filter((s) => s.type === 'steps').length;
  const counts = new Map<string, number>();
  for (const s of steps) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  const failed = steps.filter((s) => s.result?.isError).length;
  const files = steps.reduce((n, s) => n + (s.result?.files?.length ?? 0), 0);
  const pictures = steps.reduce((n, s) => n + (s.result?.images?.length ?? 0), 0);
  return (
    <div className="border-b border-line/70 last:border-b-0">
      <button data-testid="work" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-6 w-full items-center gap-1.5 px-2.5 text-left text-[11.5px] text-soft hover:bg-raised">
        <Chevron open={open} />
        <span className="shrink-0">{took ? `Worked ${took}` : 'Work'}</span>
        <span className="flex min-w-0 flex-1 gap-1 overflow-hidden">
          {[...counts].sort((a, b) => b[1] - a[1]).map(([n, c]) => <span key={n} className="chip" style={toolTone(n)}>{toolName(n)} {c}</span>)}
          {files > 0 && <span className="shrink-0">{plural(files, 'file')}</span>}
          {pictures > 0 && <span className="shrink-0">{plural(pictures, 'image')}</span>}
          {notes > 0 && <span className="shrink-0">{plural(notes, 'note')}</span>}
        </span>
        {failed > 0 && <span className="shrink-0 text-alert">{failed} failed</span>}
      </button>
      {open && (
        <div className="space-y-1 px-1.5 pb-1.5">
          {segments.map((s) => s.type === 'steps'
            ? <div key={s.id}>{s.steps.map((x, i) => (
              <StepRow key={i} s={x} where={where} aimed={x.seq === aim} openAgent={openAgent} agent={subagents.find((a) => a.toolUseId && a.toolUseId === x.call?.toolUseId)} />
            ))}</div>
            : <MessageItem key={s.id} m={s.message} blocks={s.blocks} session={session} agent={where.agent} aimed={s.message.seq === aim} />)}
        </div>
      )}
    </div>
  );
}

type Shared = { view: SessionView; where: Where; openAgent: (id: string) => void; all: boolean; session: string };

/** One question and its outcome. */
const TurnCard = memo(({ turn, number, messages, aim, view, where, openAgent, all, session }: Shared & { turn: Turn; number: number; messages: ViewMessage[]; aim?: number }) => {
  const [folded, setFolded] = useState(false);
  const { segments } = useMemo(() => arrange(messages), [messages]);
  useEffect(() => { if (aim) setFolded(false); }, [aim]);
  const first = segments[0];
  const asked = first?.type === 'message' && first.message.role === 'user' && first.message.seq === turn.seq ? first : undefined;
  const rest = asked ? segments.slice(1) : segments;
  const at = rest.findLastIndex((s) => s.type === 'message' && s.message.role === 'assistant' && s.blocks.some((b) => b.kind === 'text'));
  const answer = at >= 0 ? (rest[at] as Extract<Segment, { type: 'message' }>) : undefined;
  const text = asked?.blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('\n\n') ?? '';
  const work = { where, subagents: view.subagents, openAgent, aim, all, session };
  const left = messages.some((m) => m.alternate);
  return (
    <section data-testid="turn" data-seq={turn.seq} aria-label={`Question ${number}`} className={`overflow-clip rounded-md border border-line ${left ? 'opacity-70' : ''}`}>
      <header id={`m${turn.seq}`} className={`group flex items-start gap-2 bg-mine py-1 pr-2 pl-1.5 ${aim === turn.seq ? 'landed' : ''}`}>
        <button aria-expanded={!folded} aria-label={folded ? 'Unfold question' : 'Fold question'} onClick={() => setFolded(!folded)}
          className="mt-px h-[17px] min-w-[19px] shrink-0 rounded-sm bg-accent px-1 text-[10.5px] leading-[17px] font-semibold text-on-accent tabular-nums">{number}</button>
        <div className="min-w-0 flex-1 font-medium">
          {left && <p className="text-[11px] font-normal text-soft">From a path you left</p>}
          {folded ? <p className="truncate">{turn.title}</p> : <>
            {text ? <Mine text={text} open={aim === turn.seq} /> : !asked?.blocks.some((b) => b.images || b.files) && <p>{turn.title}</p>}
            <Attached blocks={asked?.blocks ?? []} session={session} agent={where.agent} />
          </>}
        </div>
        {text && <Copy text={() => text} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />}
        <time className="shrink-0 text-[11px] leading-[18px] text-soft tabular-nums" title={turn.time && new Date(turn.time).toLocaleString()}>{time(turn.time)}</time>
      </header>
      {!folded && <>
        <Work {...work} segments={answer ? rest.slice(0, at) : rest} took={turn.steps ? minutes(turn.time, turn.end) : ''} />
        {answer && <div className="py-1.5"><MessageItem m={answer.message} blocks={answer.blocks} session={session} agent={where.agent} aimed={answer.message.seq === aim} /></div>}
        {answer && <Work {...work} segments={rest.slice(at + 1)} took="" />}
      </>}
    </section>
  );
});

function MemoryFile({ m, session, aimed }: { m: ViewMessage; session: string; aimed: boolean }) {
  const { path, deleted, versions } = m.file!;
  const [old, setOld] = useState<{ at: number; text: string }>();
  const [error, setError] = useState('');
  const text = old?.text ?? m.blocks[0]?.text ?? '';
  const choose = async (at: number) => {
    setError('');
    if (at < 0) return setOld(undefined);
    try {
      setOld({ at, text: await bridge.call('memoryVersion', session, path, at) });
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <article id={`m${m.seq}`} className={`rounded border border-line ${aimed ? 'landed' : ''}`}>
      <header className="flex h-6 items-center gap-2 border-b border-line bg-raised px-2 text-[12px]">
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] font-medium select-text">{path}</span>
        {deleted && <span className="text-accent">Only in Sessionkeep</span>}
        {versions.length > 0 ? (
          <select aria-label={`Version of ${path}`} className="field h-[18px]" value={old?.at ?? -1} onChange={(e) => void choose(Number(e.target.value))}>
            <option value={-1}>Latest, {when(m.time)}</option>
            {versions.map((v, i) => <option key={i} value={i}>Saved {new Date(v.savedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</option>).reverse()}
          </select>
        ) : <time className="text-soft">{when(m.time)}</time>}
        <Copy text={() => text} />
      </header>
      <div className="px-2 py-1.5">{error ? <p className="text-alert">{error}</p> : <Prose text={text.replace(/^---\n([\s\S]*?)\n---\n/, '```yaml\n$1\n```\n')} />}</div>
    </article>
  );
}

/** Long pastes take over a conversation, so show the start and let the reader open the rest. */
function Mine({ text, open: forced }: { text: string; open: boolean }) {
  const lines = text.split('\n').length;
  const long = lines > 10 || text.length > 900;
  const [open, setOpen] = useState(forced);
  useEffect(() => { if (forced) setOpen(true); }, [forced]);
  return (
    <div>
      <p className={`text whitespace-pre-wrap ${long && !open ? 'line-clamp-6' : ''}`}>{text}</p>
      {long && <button aria-expanded={open} className="text-[11.5px] text-accent hover:underline" onClick={() => setOpen(!open)}>{open ? 'Show less' : `Show all${lines > 10 ? ` ${lines} lines` : ''}`}</button>}
    </div>
  );
}

const time = (iso?: string) => iso && new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const MessageItem = memo(({ m, blocks, aimed, session, agent }: { m: ViewMessage; blocks: ViewBlock[]; aimed: boolean; session: string; agent?: string }) => {
  if (m.role === 'memory') return <MemoryFile m={m} session={session} aimed={aimed} />;
  if (m.role === 'divider') return <div id={`m${m.seq}`} className="flex items-center gap-2 text-[11px] text-soft"><hr className="flex-1 border-line" />{blocks[0]!.text}<hr className="flex-1 border-line" /></div>;
  const text = blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('\n\n');
  const mine = m.role === 'user' || m.role === 'tool';
  const body = blocks.map((b, i) => b.images || b.files ? <Attached key={i} blocks={[b]} session={session} agent={agent} /> : b.kind !== 'text' ? <p key={i} className="text-soft">{b.text}</p>
    : mine ? <Mine key={i} text={b.text} open={aimed} /> : <Prose key={i} text={b.text} />);
  return (
    <article id={`m${m.seq}`} aria-label={mine ? 'You' : 'Claude'} className={`group relative rounded px-2.5 ${mine ? 'bg-mine py-1 pr-20' : 'pr-20'} ${aimed ? 'landed' : ''} ${m.alternate ? 'opacity-70' : ''}`}>
      {m.alternate && <p className="text-[11px] text-soft">From a path you left</p>}
      {m.role === 'summary' ? <details><summary className="cursor-default text-[12px] text-soft">Summary of earlier messages</summary>{body}</details> : <div className="space-y-1.5">{body}</div>}
      <span className={`absolute right-2 flex h-5 items-center gap-1 ${mine ? 'top-1' : 'top-0'}`}>
        {text && <Copy text={() => text} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />}
        <time className={`text-[11px] text-soft tabular-nums ${mine ? '' : 'opacity-0 group-hover:opacity-100'}`} title={m.time && new Date(m.time).toLocaleString()}>{time(m.time)}</time>
      </span>
    </article>
  );
});

type Tab = 'story' | 'files' | 'commands';
type Panel = 'share' | 'restore' | 'delete';

export function Reader({ session, target, revision, all, setAll, inset, onDeleted }: {
  session: string; target?: { seq: number; agent?: string }; revision: number; all: boolean; setAll: (all: boolean) => void; inset: boolean; onDeleted: () => void;
}) {
  const [agent, setAgent] = useState(target?.agent);
  const [view, setView] = useState<SessionView>();
  const [tab, setTab] = useState<Tab>('story');
  const [error, setError] = useState('');
  // The number changes on every jump, so going to the same place twice still works.
  const [focus, setFocus] = useState(target && { seq: target.seq, n: 0 });
  const [here, setHere] = useState<number>();
  const [finding, setFinding] = useState(false);
  const [panel, setPanel] = useState<Panel>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; command?: string }>();
  const scroller = useRef<HTMLDivElement>(null);
  const keep = useRef<number>(undefined);
  const latest = useRef(0);

  const load = useCallback(async (from: number, count: number, who = agent) => {
    const turn = ++latest.current;
    try {
      const v = await bridge.call('session', session, who, from, count);
      if (turn !== latest.current) return;
      setView(v);
      setError('');
    } catch (e) {
      if (turn === latest.current) setError(errorText(e));
    }
  }, [session, agent]);

  const goTo = useCallback((seq: number) => {
    setTab('story');
    setFocus((f) => ({ seq, n: (f?.n ?? 0) + 1 }));
    if (!view || seq <= view.from || seq > view.from + view.messages.length) void load(Math.max(0, seq - 10), PAGE);
  }, [view, load]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      void load(Math.max(0, (target?.seq ?? 1) - 10), PAGE);
    } else if (view) {
      const atEnd = view.from + view.messages.length >= view.total;
      void load(view.from, view.messages.length + (atEnd ? PAGE : 0));
    }
  }, [revision]);

  const { shownAt } = useMemo(() => arrange(view?.messages ?? []), [view]);
  const groups = useMemo(() => {
    if (!view) return [];
    const upTo = view.from + view.messages.length;
    return view.turns.flatMap((turn, i) => turn.last > view.from && turn.seq <= upTo
      ? [{ turn, number: i + 1, messages: view.messages.slice(Math.max(0, turn.seq - 1 - view.from), turn.last - view.from) }] : []);
  }, [view]);
  const aimLoaded = Boolean(focus && view && focus.seq > view.from && focus.seq <= view.from + view.messages.length);
  const aim = focus && (shownAt.get(focus.seq) ?? focus.seq);

  useLayoutEffect(() => {
    if (keep.current !== undefined && scroller.current) scroller.current.scrollTop += scroller.current.scrollHeight - keep.current;
    keep.current = undefined;
  }, [view]);
  // Runs after folded work has opened.
  useEffect(() => {
    if (!aim || !aimLoaded || tab !== 'story') return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const el = document.getElementById(`m${aim}`);
        el?.scrollIntoView({ block: el.tagName === 'HEADER' ? 'start' : 'center' });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [aim, focus?.n, aimLoaded, agent, tab]);
  useEffect(() => bridge.onMenu('find', () => setFinding(true)), []);

  const watchScroll = useCallback(() => {
    const box = scroller.current;
    if (!box) return;
    const top = box.getBoundingClientRect().top + 24;
    let current: number | undefined;
    for (const el of box.querySelectorAll<HTMLElement>('[data-seq]')) {
      if (el.getBoundingClientRect().top > top && current) break;
      current = Number(el.dataset.seq);
    }
    setHere(current);
  }, []);
  useEffect(watchScroll, [view, tab]);

  const openAgent = useCallback((id?: string) => {
    setAgent(id);
    setTab('story');
    setFocus(undefined);
    setView(undefined);
    void load(0, PAGE, id);
  }, [load]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setNotice(undefined);
    try {
      await work();
    } catch (e) {
      setNotice({ text: errorText(e) });
    }
    setBusy(false);
  };
  const restore = (elsewhere: boolean) => act(async () => {
    const folder = elsewhere ? await bridge.chooseFolder('Choose a folder for a copy of this session.') : undefined;
    if (elsewhere && !folder) return;
    const r = await bridge.call('restore', session, folder);
    setPanel(undefined);
    setNotice({ text: `${r.files ? `Restored ${plural(r.files, 'file')}` : 'Everything was already there'}${folder ? ` in ${folder}` : ''}. To continue the session, run this in a terminal:`, command: r.command });
  });
  const share = () => act(async () => {
    const path = await bridge.shareSession(session);
    if (!path) return;
    setPanel(undefined);
    setNotice({ text: `Saved as ${path}. Open it to check it, then send it to anyone.` });
  });
  const remove = () => act(async () => {
    await bridge.call('deleteSession', session);
    onDeleted();
  });

  if (!view) return <div className="drag flex h-full items-center justify-center text-soft">{error || 'Opening…'}</div>;
  const end = view.from + view.messages.length;
  const where = { session, agent, cwd: view.cwd };
  const isSession = view.kind === 'session';
  const shared = { view, where, openAgent, all, session };
  const toggle = (p: Panel) => setPanel(panel === p ? undefined : p);
  return (
    <section className="@container flex h-full flex-col">
      <header className={`drag shrink-0 border-b border-line pr-1.5 ${inset ? 'pl-[132px]' : 'pl-3'}`}>
        <div className="flex h-[34px] items-center gap-1.5">
          <h1 className="min-w-0 truncate font-semibold select-text" title={view.title}>{view.title}</h1>
          {view.originalDeleted && <span className="chip" style={tone(150)} title="Claude Code no longer has this. This is your saved copy.">Only in Sessionkeep</span>}
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-soft" title={view.cwd}>
            {[!isSession && plural(view.total, 'file'), view.end && when(view.end), view.branch].filter(Boolean).join(', ')}
          </span>
          {view.subagents.length > 0 && (
            <select aria-label="Conversation" className="field max-w-40" value={agent ?? ''} onChange={(e) => openAgent(e.target.value || undefined)}>
              <option value="">Main conversation</option>
              {view.subagents.map((s) => <option key={s.id} value={s.id}>Subagent: {s.description ?? s.id}</option>)}
            </select>
          )}
          <IconButton icon="find" label="Find" aria-pressed={finding} onClick={() => setFinding(!finding)} />
          {isSession && !agent && <IconButton icon="share" label="Share" text aria-expanded={panel === 'share'} onClick={() => toggle('share')} />}
          {isSession && <IconButton icon="restore" label="Restore" text aria-expanded={panel === 'restore'} onClick={() => toggle('restore')} />}
          {isSession && <IconButton icon="trash" label="Delete" text aria-expanded={panel === 'delete'} onClick={() => toggle('delete')} />}
        </div>
      </header>
      {isSession && (
        <div className="shrink-0 border-b border-line pr-2 pl-3">
          <Tabs label="Session" value={tab} onChange={setTab} items={[['story', 'Questions', view.turns.length], ['files', 'Files changed', view.filesEdited], ['commands', 'Commands', view.commands]]}>
            <span className="flex-1" />
            {tab === 'story' && <button className="text-[11.5px] text-accent hover:underline" onClick={() => setAll(!all)}>{all ? 'Hide steps' : 'Show all steps'}</button>}
          </Tabs>
        </div>
      )}
      {(finding || panel || notice || error) && (
        <div className="shrink-0 space-y-1.5 border-b border-line bg-raised px-3 py-1.5 text-[12px]">
          {finding && <Find session={session} agent={agent} goTo={goTo} close={() => setFinding(false)} />}
          {panel === 'share' && !agent && (
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1">Save this chat as a web page that opens in any browser? It has your questions and Claude's replies, without steps or attachments. Likely passwords and keys are hidden, but unusual ones can be missed, so check it before you send it.</p>
              <button className="btn" onClick={() => setPanel(undefined)}>Cancel</button>
              <button className="btn-small" disabled={busy} onClick={() => void share()}>Save web page…</button>
            </div>
          )}
          {panel === 'restore' && (view.originalDeleted ? (
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1">Give this session back to Claude Code? Only missing files are added. Nothing is replaced.</p>
              <button className="btn" disabled={busy} onClick={() => void restore(true)}>Copy to a folder…</button>
              <button className="btn-small" disabled={busy} onClick={() => void restore(false)}>Restore to Claude Code</button>
            </div>
          ) : (
            <div>
              <div className="flex items-center gap-2"><p className="min-w-0 flex-1">Claude Code still has this session. To continue it, run this in a terminal:</p><button className="btn" disabled={busy} onClick={() => void restore(true)}>Copy to a folder…</button></div>
              <CommandLine text={view.resume} />
            </div>
          ))}
          {panel === 'delete' && (
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1">Delete this session from Sessionkeep for good? Claude Code's own copy isn't touched, but Sessionkeep won't save this session again, even if you continue it.</p>
              <button className="btn" onClick={() => setPanel(undefined)}>Cancel</button>
              <button className="btn-danger" disabled={busy} onClick={() => void remove()}>Delete session</button>
            </div>
          )}
          {notice && <div>
            <div className="flex justify-between gap-3"><p className="select-text">{notice.text}</p><button className="text-soft hover:text-ink" onClick={() => setNotice(undefined)}>Close</button></div>
            {notice.command && <CommandLine text={notice.command} />}
          </div>}
          {error && <p className="text-alert">{error}</p>}
        </div>
      )}
      {tab === 'files' && <FilesChanged session={session} agent={agent} cwd={view.cwd} turns={view.turns} revision={revision} goTo={goTo} openAgent={openAgent} />}
      {tab === 'commands' && <Commands session={session} agent={agent} revision={revision} goTo={goTo} />}
      <div className={tab === 'story' ? 'flex min-h-0 flex-1' : 'hidden'}>
        <div ref={scroller} onScroll={watchScroll} data-testid="conversation" className="min-h-0 min-w-0 flex-1 overflow-y-auto px-2 py-2 [overflow-anchor:none]" tabIndex={0}>
          <div className="max-w-[880px] space-y-2">
            {view.from > 0 && <button className="btn" onClick={() => {
              keep.current = scroller.current?.scrollHeight;
              setFocus(undefined);
              const from = Math.max(0, view.from - PAGE);
              void load(from, end - from);
            }}>Show earlier</button>}
            {isSession
              ? groups.map((g) => <TurnCard key={g.turn.seq} {...g} {...shared} aim={aim && aim >= g.turn.seq && aim <= g.turn.last ? aim : undefined} />)
              : view.messages.map((m) => <MemoryFile key={m.file!.path} m={m} session={session} aimed={m.seq === aim} />)}
            {!view.messages.length && <p className="text-soft">Nothing here yet.</p>}
            {end < view.total && <button className="btn" onClick={() => void load(view.from, view.messages.length + PAGE)}>Show later ({plural(view.turns.filter((t) => t.seq > end).length, 'question')} left)</button>}
          </div>
        </div>
        {isSession && view.turns.length > 1 && <Outline turns={view.turns} here={here} goTo={goTo} />}
      </div>
    </section>
  );
}

const CommandLine = ({ text }: { text: string }) => (
  <div className="mt-1 flex items-center gap-2"><code className="code flex-1 rounded bg-paper px-2 py-1 whitespace-nowrap">{text}</code><Copy text={() => text} /></div>
);

/** Every question in the session, for jumping straight to one. */
function Outline({ turns, here, goTo }: { turns: Turn[]; here?: number; goTo: (seq: number) => void }) {
  const list = useRef<HTMLElement>(null);
  // Braces matter: scrollIntoView now returns a promise, which React would take for a cleanup function.
  useEffect(() => { void list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' }); }, [here]);
  return (
    <nav ref={list} aria-label="Questions in this session" className="hidden w-[212px] shrink-0 overflow-y-auto border-l border-line px-1.5 py-2 text-[11.5px] @3xl:block">
      {turns.map((t, i) => (
        <button key={t.seq} aria-current={here === t.seq} title={t.title} onClick={() => goTo(t.seq)}
          className="flex w-full items-baseline gap-1.5 rounded px-1.5 py-0.5 text-left text-soft hover:bg-raised hover:text-ink aria-[current=true]:bg-mine aria-[current=true]:text-ink">
          <span className="w-4 shrink-0 text-right text-[10.5px] tabular-nums">{i + 1}</span>
          <span className="min-w-0 flex-1 truncate">{t.title}</span>
          {t.edits > 0 && <span className="chip" style={tone(150)} title={plural(t.edits, 'edit')}>{t.edits}</span>}
          {t.failed > 0 && <span aria-label={`${t.failed} failed`} title={plural(t.failed, 'failed step')} className="size-1.5 shrink-0 self-center rounded-full bg-alert" />}
        </button>
      ))}
    </nav>
  );
}

function Find({ session, agent, goTo, close }: { session: string; agent?: string; goTo: (seq: number) => void; close: () => void }) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState<number[]>();
  const [at, setAt] = useState(0);
  const jump = useRef(goTo);
  jump.current = goTo;
  useEffect(() => {
    setHits(undefined);
    if (!text.trim()) return;
    let current = true;
    const wait = setTimeout(() => void bridge.call('find', session, agent, text.trim()).then((found) => {
      if (!current) return;
      setHits(found);
      setAt(0);
      if (found[0]) jump.current(found[0]);
    }, () => current && setHits([])), 200);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [text, session, agent]);
  const step = (by: number) => {
    if (!hits?.length) return;
    const next = (at + by + hits.length) % hits.length;
    setAt(next);
    goTo(hits[next]!);
  };
  return (
    <div className="flex items-center gap-1.5">
      <input autoFocus type="search" aria-label="Find in this session" placeholder="Find in this session" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') step(e.shiftKey ? -1 : 1); if (e.key === 'Escape') close(); }} className="field w-56" />
      <span className="min-w-16 text-[12px] text-soft tabular-nums" role="status">{hits && (hits.length ? `${at + 1} of ${hits.length}` : 'Not found')}</span>
      <button className="btn" disabled={!hits?.length} onClick={() => step(-1)}>Previous</button>
      <button className="btn" disabled={!hits?.length} onClick={() => step(1)}>Next</button>
      <button className="btn" onClick={close}>Done</button>
    </div>
  );
}
