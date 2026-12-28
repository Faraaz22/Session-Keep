import { useMemo, useState, type ReactNode } from 'react';
import { EVERY_PROJECT, type Row, type SidebarView } from '../api.ts';
import { projectOf } from '../../src/projects.ts';
import { projectTone } from './bits.tsx';

const FEW = 5, MORE = 10;
/** With this many projects, the list to choose from gets its own search box. */
const MANY = 8;

const Chevron = ({ open }: { open: boolean }) => (
  <svg aria-hidden viewBox="0 0 8 8" className={`size-2 shrink-0 text-frame-soft ${open ? 'rotate-90' : ''}`}><path d="M2 .8 5.6 4 2 7.2" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
);
const isSession = (r: Row) => r.kind === 'session';
const HEADING = 'text-[10.5px] font-semibold text-frame-soft';

/** Rows of the projects in view. */
export const inView = (rows: Row[], view: SidebarView) => {
  if (!view.only) return rows;
  const chosen = new Set(view.chosen);
  return rows.filter((r) => chosen.has(projectOf(r.key)) || projectOf(r.key) === EVERY_PROJECT);
};

export function Projects({ rows, view, change, labels, reading, entry }: {
  rows: Row[]; view: SidebarView; change: (c: Partial<SidebarView>) => void; labels: Map<string, string>;
  /** The project that is open because one of its sessions is being read. */
  reading?: string;
  entry: (r: Row, recent?: boolean) => ReactNode;
}) {
  const [extra, setExtra] = useState<Record<string, number>>({});
  const [choosing, setChoosing] = useState(false);
  const [fresh, setFresh] = useState<string[]>([]);
  const [filter, setFilter] = useState('');

  // Newest project first. What applies to every project is not one of them, so it goes last.
  const all = useMemo(() => {
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const dir = projectOf(r.key);
      if (groups.has(dir)) groups.get(dir)!.push(r);
      else groups.set(dir, [r]);
    }
    return groups;
  }, [rows]);
  const dirs = [...all.keys()].filter((d) => d !== EVERY_PROJECT);
  const chosen = new Set(view.chosen), known = new Set(view.known);
  const shown = view.only ? dirs.filter((d) => chosen.has(d)) : dirs;
  const news = view.only ? dirs.filter((d) => !known.has(d) && !chosen.has(d)) : [];
  const recent = shown.length > 1 ? inView(rows, view).filter(isSession).slice(0, FEW) : [];

  const isOpen = (dir: string) => view.open.includes(dir) || (dir === reading && dir !== view.shut);
  const toggle = (dir: string) => {
    if (isOpen(dir)) {
      change({ open: view.open.filter((d) => d !== dir), ...(dir === reading ? { shut: dir } : {}) });
      setExtra(({ [dir]: _, ...rest }) => rest);
    } else change({ open: [...view.open, dir], ...(dir === view.shut ? { shut: undefined } : {}) });
  };
  const choose = () => {
    if (!choosing) {
      setFresh(news);
      setFilter('');
      if (news.length) change({ known: dirs });
    }
    setChoosing(!choosing);
  };
  const pick = (only: boolean) => {
    setFresh([]);
    // Start from the project being read, so the list is never suddenly empty.
    const start = view.chosen.length ? view.chosen : [reading && dirs.includes(reading) ? reading : dirs[0]!];
    change(only ? { only, chosen: start, known: dirs } : { only });
  };

  const wanted = filter.trim().toLowerCase();
  const offered = dirs.filter((d) => !wanted || labels.get(d)!.toLowerCase().includes(wanted));
  return (
    <>
      {recent.length > 0 && <section aria-label="Recent" data-testid="recent" className="mb-2">
        <h2 className={HEADING}><button aria-expanded={!view.recentShut} onClick={() => change({ recentShut: !view.recentShut })}
          className="flex h-5 w-full items-center gap-1.5 rounded px-1.5 text-left hover:bg-white/8 hover:text-frame-ink"><Chevron open={!view.recentShut} />Recent</button></h2>
        {!view.recentShut && <ul>{recent.map((r) => entry(r, true))}</ul>}
      </section>}

      {dirs.length > 1 && <div className="flex h-5 items-center justify-between pl-1.5">
        <h2 className={HEADING}>Projects</h2>
        <button aria-expanded={choosing} aria-label={`Choose projects: ${view.only ? `${shown.length} of ${dirs.length} shown` : 'all shown'}${news.length ? `, ${news.length} new` : ''}`} onClick={choose}
          className="flex h-[18px] items-center gap-1 rounded px-1.5 text-[10.5px] text-frame-soft tabular-nums hover:bg-white/10 hover:text-frame-ink aria-expanded:bg-frame-on aria-expanded:text-frame-ink">
          {news.length > 0 && <span className="font-medium text-good">{news.length} new</span>}
          {view.only ? `${shown.length} of ${dirs.length}` : 'All'}<Chevron open={choosing} />
        </button>
      </div>}
      {choosing && dirs.length > 1 && (
        <div role="group" aria-label="Projects to show" data-chooser className="mb-1.5 rounded bg-frame-field p-1.5 text-[12px]" onKeyDown={(e) => { if (e.key === 'Escape') setChoosing(false); }}>
          <label className="flex h-5 items-center gap-1.5"><input type="radio" name="projects" checked={!view.only} onChange={() => pick(false)} />All projects</label>
          <label className="flex h-5 items-center gap-1.5"><input type="radio" name="projects" checked={view.only} onChange={() => pick(true)} />Only the ones I choose</label>
          {view.only && <div className="mt-1 border-t border-white/10 pt-1">
            {dirs.length > MANY && <input type="search" aria-label="Find a project" placeholder="Find a project…" value={filter} onChange={(e) => setFilter(e.target.value)}
              className="mb-1 h-[22px] w-full rounded bg-frame px-1.5 text-frame-ink placeholder:text-frame-soft" />}
            <ul className="max-h-52 overflow-y-auto [scrollbar-width:thin]">{offered.map((d) => (
              <li key={d}><label className="flex h-5 items-center gap-1.5" title={labels.get(d)}>
                <input type="checkbox" checked={chosen.has(d)} onChange={() => change({ chosen: chosen.has(d) ? view.chosen.filter((x) => x !== d) : [...view.chosen, d] })} />
                <span className="min-w-0 flex-1 truncate">{labels.get(d)}</span>
                {fresh.includes(d) && <span className="text-[10.5px] text-good">New</span>}
                <span className="pr-1 text-[10.5px] text-frame-soft tabular-nums">{all.get(d)!.filter(isSession).length || ''}</span>
              </label></li>
            ))}</ul>
            {!offered.length && <p className="text-frame-soft">No project has that name.</p>}
          </div>}
        </div>
      )}
      {view.only && !shown.length && <p className="px-1.5 py-1 text-[12px] text-frame-soft">No projects chosen. Search still finds everything.</p>}

      {[...shown, ...(all.has(EVERY_PROJECT) ? [EVERY_PROJECT] : [])].map((dir) => {
        const items = all.get(dir)!, sessions = items.filter(isSession), memory = items.filter((r) => !isSession(r));
        const open = isOpen(dir), limit = FEW + (extra[dir] ?? 0), name = labels.get(dir)!;
        return (
          <section key={dir} aria-label={name} data-testid="project" className="mb-0.5">
            <button aria-expanded={open} title={name} onClick={() => toggle(dir)} className="flex h-[22px] w-full items-center gap-1.5 rounded px-1.5 text-left text-[11.5px] font-semibold hover:bg-white/8">
              <Chevron open={open} />
              <span aria-hidden className="tile" style={projectTone(name)}>{[...name][0]?.toUpperCase()}</span>
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <span className="text-[10.5px] font-normal text-frame-soft tabular-nums">{sessions.length || ''}</span>
            </button>
            {open && <div className="pl-3.5">
              <ul>{sessions.slice(0, limit).map((r) => entry(r))}</ul>
              {sessions.length > limit && <button aria-label={`Show more from ${name}`} onClick={() => setExtra({ ...extra, [dir]: (extra[dir] ?? 0) + MORE })}
                className="h-5 rounded px-1.5 text-[11.5px] text-frame-soft hover:text-frame-ink hover:underline">Show more</button>}
              {memory.length > 0 && <ul>{memory.map((r) => entry(r))}</ul>}
            </div>}
          </section>
        );
      })}
    </>
  );
}
