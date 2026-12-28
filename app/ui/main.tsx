import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { EVERYTHING, projectLabels, projectOf } from '../../src/projects.ts';
import type { Hit, Row, Settings, SidebarView, Status, Updates } from '../api.ts';
import { Icon, IconButton, Logo } from './bits.tsx';
import { errorText, bridge, when } from './bridge.ts';
import { headline, isProtected, Protection, type SettingsTab } from './Protection.tsx';
import { inView, Projects } from './Projects.tsx';
import { Reader } from './Reader.tsx';
import { Recover, Welcome } from './Setup.tsx';
import './style.css';

/** Search marks matches as [word]. Only pairs of brackets are styled; the text itself is never treated as HTML. */
const Excerpt = ({ text }: { text: string }) => (
  <>{text.replace(/\s+/g, ' ').split(/(\[[^[\]]{1,60}\])/).map((s, i) => (i % 2 ? <mark key={i} className="rounded-xs bg-found px-0.5 text-[#1c1c1c] dark:text-white">{s.slice(1, -1)}</mark> : s))}</>
);

const NoteIcon = () => (
  <svg aria-hidden viewBox="0 0 12 12" className="size-3 shrink-0 text-warn"><path d="M2.5 1.5h4.6l2.4 2.4v6.6h-7zM4.3 5.7h3.4M4.3 7.8h3.4" fill="none" stroke="currentColor" /></svg>
);

function App() {
  const [status, setStatus] = useState<Status>();
  const [settings, setSettings] = useState<Settings>();
  useEffect(() => {
    void bridge.settings().then(setSettings);
    void bridge.status().then((s) => setStatus((old) => old ?? s));
    return bridge.onStatus(setStatus);
  }, []);
  useLayoutEffect(() => {
    if (settings) document.documentElement.dataset.theme = settings.theme;
  }, [settings]);
  if (!status || !settings) return null;
  if (status.phase === 'needs-setup') return <Welcome />;
  if (status.phase === 'needs-key') return <Recover />;
  return <Library status={status} settings={settings} setSettings={setSettings} />;
}

function Library({ status, settings, setSettings }: { status: Status; settings: Settings; setSettings: (s: Settings) => void }) {
  const [sidebar, setSidebar] = useState(true);
  const [allSteps, setAllSteps] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [view, setView] = useState<SidebarView>();
  /** The project that is open because one of its sessions is being read. */
  const [reading, setReading] = useState<string>();
  const [hits, setHits] = useState<Hit[]>();
  const [question, setQuestion] = useState('');
  const [open, setOpen] = useState<{ key: string; target?: { seq: number; agent?: string }; n: number }>();
  const [panel, setPanel] = useState<SettingsTab | false>(false);
  const [updates, setUpdates] = useState<Updates>();
  const [error, setError] = useState('');
  const box = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);

  useEffect(() => {
    // The view is read once. After that the window has the latest one.
    if (status.revision) void Promise.all([bridge.call('sessions'), bridge.call('sidebar')])
      .then(([r, v]) => (setRows(r), setView((old) => old ?? v), setError('')), (e) => setError(errorText(e)));
  }, [status.revision]);
  useEffect(() => {
    void bridge.updates().then((u) => setUpdates((old) => old ?? u));
    return bridge.onUpdates(setUpdates);
  }, []);
  useEffect(() => {
    const off = [
      bridge.onMenu('focus-search', () => {
        setSidebar(true);
        setTimeout(() => box.current?.select());
      }),
      bridge.onMenu('sidebar', () => setSidebar((on) => !on)),
      bridge.onMenu('steps', () => setAllSteps((on) => !on)),
      bridge.onMenu('settings', () => setPanel((p) => p || 'protection')),
    ];
    return () => off.forEach((f) => f());
  }, []);
  useEffect(() => {
    if (!question.trim()) return setHits(undefined);
    let current = true;
    const wait = setTimeout(() => void bridge.call('search', question).then(
      (h) => current && (setHits(h), setError('')), (e) => current && setError(errorText(e))), 150);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [question, status.revision]);

  const change = (c: Partial<SidebarView>) => {
    const next = { ...(view ?? EVERYTHING), ...c };
    setView(next);
    void bridge.call('setSidebar', next).catch((e) => setError(errorText(e)));
  };
  const labels = useMemo(() => projectLabels([...new Map(rows.map((r) => [projectOf(r.key), { dir: projectOf(r.key), name: r.project, path: r.path }])).values()]), [rows]);
  const visible = useMemo(() => inView(rows, view ?? EVERYTHING), [rows, view]);
  const shown: (Row | Hit)[] = hits ?? visible;
  /** From inside a project, the others stay as they are, so nothing moves under the pointer. */
  const show = (r: Row | Hit, inside = false) => {
    setPanel(false);
    if (!inside) {
      setReading(projectOf(r.key));
      if (view?.shut) change({ shut: undefined });
    }
    const target = 'excerpt' in r && r.message ? { seq: r.message, agent: r.agent ?? undefined } : undefined;
    setOpen((o) => ({ key: r.key, target, n: (o?.n ?? 0) + 1 }));
  };
  /** Asks again rather than trusting the list, which may still show results for an earlier question. */
  const openBest = async () => {
    if (!question.trim()) return shown[0] && show(shown[0]);
    try {
      const [best] = await bridge.call('search', question);
      if (best) show(best);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const move = (e: KeyboardEvent) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || (e.target as HTMLElement).closest('[data-chooser]')) return;
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1);
    e.preventDefault();
    if (at < 0) box.current?.focus();
    else items[at]?.focus();
  };

  // Start on the latest session instead of an empty page.
  useEffect(() => {
    if (open && rows.some((r) => r.key === open.key)) return;
    const latest = visible.find((r) => r.kind === 'session') ?? visible[0] ?? rows[0];
    setOpen(latest && { key: latest.key, n: 0 });
    setReading(latest && projectOf(latest.key));
  }, [rows, open?.key]);

  const alert = status.phase === 'stopped' || status.problems.length > 0;
  const entry = (r: Row | Hit, outside = true) => (
    <li key={r.key}>
      <button onClick={() => show(r, !outside)} aria-current={!panel && open?.key === r.key} title={r.originalDeleted ? `${r.title}\nOnly in Sessionkeep: Claude Code no longer has it` : r.title}
        className="block w-full rounded px-1.5 py-px text-left hover:bg-white/8 aria-[current=true]:bg-frame-on">
        <span className="flex h-5 items-center gap-1.5">
          {r.kind !== 'session' && <NoteIcon />}
          <span className="min-w-0 flex-1 truncate">{r.title}</span>
          {Boolean(r.originalDeleted) && <span className="size-1.5 shrink-0 rounded-full bg-good"><span className="sr-only">Only in Sessionkeep</span></span>}
          <span className="shrink-0 text-[10.5px] text-frame-soft tabular-nums">{when(r.end)}</span>
        </span>
        {'excerpt' in r && (
          <span className="mb-0.5 line-clamp-2 text-[11px] leading-snug break-words text-frame-soft">
            <span className="font-medium text-frame-ink">{labels.get(projectOf(r.key)) ?? r.project}</span> <Excerpt text={r.excerpt} />
          </span>
        )}
      </button>
    </li>
  );
  const toggle = <IconButton icon="sidebar" label={sidebar ? 'Hide sidebar' : 'Show sidebar'} onClick={() => setSidebar(!sidebar)}
    className={sidebar ? 'grid h-[22px] w-6 place-items-center rounded text-frame-soft hover:bg-white/10 hover:text-frame-ink' : 'icon-btn'} />;
  const settingsButton = sidebar
    ? <button onClick={() => setPanel(!panel && 'protection')} aria-pressed={Boolean(panel)} title="Settings (⌘,)" className="flex h-[22px] items-center gap-1 rounded px-1.5 text-[12px] text-frame-ink hover:bg-white/10 aria-pressed:bg-frame-on"><Icon name="gear" />Settings</button>
    : <IconButton icon="gear" label="Settings" aria-pressed={Boolean(panel)} onClick={() => setPanel(!panel && 'protection')} />;

  return (
    <div className="relative flex h-full">
      {!sidebar && <div className="drag absolute top-1.5 left-[74px] z-10 flex">{toggle}{settingsButton}</div>}
      <aside hidden={!sidebar} className={sidebar ? 'flex w-[240px] shrink-0 flex-col bg-frame text-[12.5px] text-frame-ink' : ''} onKeyDown={move}>
        <div className="drag flex h-[34px] shrink-0 items-center justify-end gap-0.5 pr-1.5">{settingsButton}{toggle}</div>
        <div className="px-1.5 pb-1.5">
          <input ref={box} type="search" autoFocus aria-label="Search all sessions" placeholder="How did I fix…" value={question} onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setQuestion(''); if (e.key === 'Enter') void openBest(); }}
            className="h-6 w-full rounded bg-frame-field px-2 text-frame-ink placeholder:text-frame-soft" />
        </div>
        <nav ref={list} aria-label="Sessions" data-testid="sessions" className="min-h-0 flex-1 overflow-y-auto px-1.5 [scrollbar-width:thin]">
          {hits ? <ul>{hits.map((h) => entry(h))}</ul>
            : view && rows.length > 0 && <Projects rows={rows} view={view} change={change} labels={labels} reading={reading} entry={(r, recent = false) => entry(r, recent)} />}
          {!(hits ?? rows).length && !error && (
            <p className="px-1.5 py-2 text-[12px] text-frame-soft">
              {hits ? 'Nothing matches. Try fewer or different words.' : status.phase === 'importing' ? 'Your sessions will appear here.' : 'No Claude Code sessions yet. New ones appear here automatically.'}
            </p>
          )}
          {error && <p className="px-1.5 py-2 text-warn">{error}</p>}
        </nav>
        {updates?.available && (
          <button onClick={() => setPanel('updates')} className="flex h-[26px] shrink-0 items-center gap-1.5 bg-frame-on px-2.5 text-left text-[11px] font-medium hover:brightness-110">
            <Icon name="download" /><span className="min-w-0 flex-1 truncate">Version {updates.available.version} is available</span>
          </button>
        )}
        <button data-testid="protection" onClick={() => setPanel(!panel && 'protection')} aria-pressed={Boolean(panel)} title="See what is protected"
          className="flex h-[26px] shrink-0 items-center gap-1.5 bg-frame-field px-2.5 text-left text-[11px] hover:bg-frame-on aria-pressed:bg-frame-on">
          <Logo alert={alert} className={`size-3.5 shrink-0 ${alert ? 'text-warn' : isProtected(status) ? 'text-good' : 'text-frame-soft'}`} />
          <span className="min-w-0 flex-1 truncate">{headline(status)}</span>
        </button>
      </aside>
      <main className="min-w-0 flex-1 bg-paper">
        {panel ? <Protection key={panel} start={panel} updates={updates} status={status} settings={settings} setSettings={setSettings} close={() => setPanel(false)} inset={!sidebar} />
          : open ? <Reader key={`${open.key}:${open.n}`} session={open.key} target={open.target} revision={status.revision} all={allSteps} setAll={setAllSteps} inset={!sidebar} onDeleted={() => setOpen(undefined)} />
          : <div className="drag flex h-full items-center justify-center text-soft">Your sessions and memory will open here.</div>}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
