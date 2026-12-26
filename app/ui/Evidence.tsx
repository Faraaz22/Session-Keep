import { useEffect, useState } from 'react';
import type { Command, FileChanges, Turn } from '../api.ts';
import { errorText, bridge } from './bridge.ts';
import { Copy } from './bits.tsx';

const LIMIT = 300;
const AROUND = 2;

/** Shows what changed, with a little of what stayed the same around it. */
function Diff({ before, after }: { before: string; after: string }) {
  const a = before ? before.split('\n') : [], b = after ? after.split('\n') : [];
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const rows: [sign: string, text: string][] = [
    ...a.slice(Math.max(0, start - AROUND), start).map((t): [string, string] => [' ', t]),
    ...a.slice(start, a.length - end).map((t): [string, string] => ['-', t]),
    ...b.slice(start, b.length - end).map((t): [string, string] => ['+', t]),
    ...b.slice(b.length - end, b.length - end + AROUND).map((t): [string, string] => [' ', t]),
  ];
  const look: Record<string, string> = { '-': 'bg-[light-dark(oklch(0.95_0.035_25),oklch(0.32_0.06_25))]', '+': 'bg-[light-dark(oklch(0.95_0.045_150),oklch(0.32_0.05_150))]', ' ': 'text-soft' };
  return (
    <div className="code overflow-x-auto rounded border border-line">
      <div className="w-max min-w-full">{rows.slice(0, LIMIT).map(([sign, text], i) => <div key={i} className={`px-2 whitespace-pre ${look[sign]}`}>{sign} {text}</div>)}</div>
      {rows.length > LIMIT && <p className="px-2 py-1 text-soft">{rows.length - LIMIT} more lines</p>}
    </div>
  );
}

function useSaved<T>(ask: () => Promise<T>, deps: unknown[]) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    ask().then((v) => current && (setValue(v), setError('')), (e) => current && setError(errorText(e)));
    return () => { current = false; };
  }, deps);
  return { value, error };
}
const Note = ({ children }: { children: string }) => <p className="px-3 py-3 text-soft">{children}</p>;
type Props = { session: string; agent?: string; revision: number; goTo: (seq: number) => void };

export function FilesChanged({ session, agent, cwd, turns, revision, goTo, openAgent }: Props & { cwd?: string; turns: Turn[]; openAgent: (id: string) => void }) {
  const { value: files, error } = useSaved<FileChanges[]>(() => bridge.call('changes', session, agent), [session, agent, revision]);
  if (error) return <Note>{error}</Note>;
  if (!files) return <Note>Reading changes…</Note>;
  if (!files.length) return <Note>No changed files were found in this session.</Note>;
  const question = (seq: number) => turns.findIndex((t) => seq >= t.seq && seq <= t.last) + 1;
  return (
    <div data-testid="files" className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
      {files.map((f) => (
        <details key={f.path} className="border-b border-line last:border-b-0">
          <summary className="flex h-6 cursor-default items-center gap-2 rounded px-1.5 text-[12px] hover:bg-raised" title={f.path}>
            <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{cwd && f.path.startsWith(`${cwd}/`) ? f.path.slice(cwd.length + 1) : f.path}</span>
            {f.changes.length > 1 && <span className="text-[11px] text-soft">{f.changes.length} edits</span>}
            {f.changes.at(-1)!.by === 'deleted' && !f.changes.at(-1)!.failed ? <span className="text-[11px] text-alert">Deleted</span>
              : f.changes.every((c) => c.command) && <span className="text-[11px] text-soft">By command</span>}
            {f.added + f.removed > 0 && <>
              <span className="text-[11px] text-[light-dark(oklch(0.48_0.12_150),oklch(0.82_0.13_150))] tabular-nums">+{f.added.toLocaleString()}</span>
              <span className="text-[11px] text-alert tabular-nums">−{f.removed.toLocaleString()}</span>
            </>}
          </summary>
          <div className="space-y-2 px-1.5 pt-1 pb-2">
            {f.changes.map((c, i) => (
              <div key={i}>
                <div className="flex items-center gap-2 text-[11px] text-soft">
                  {c.agent ? <button className="text-accent hover:underline" onClick={() => openAgent(c.agent!)}>From a subagent</button>
                    : <button className="text-accent hover:underline" onClick={() => goTo(c.seq)}>From question {question(c.seq)}</button>}
                  {c.command && <span>{c.by === 'deleted' ? 'Deleted by this command' : 'Changed by this command'}</span>}
                  {c.failed && <span className="text-alert">{c.command ? 'This command failed' : 'This edit failed'}</span>}
                  {c.cut && <span>Shortened</span>}
                  <Copy text={() => c.command ?? c.after} className="ml-auto" />
                </div>
                {c.command ? <pre className="code max-h-72 overflow-auto rounded bg-raised px-2 py-1 whitespace-pre-wrap">{c.command}</pre> : <Diff before={c.before} after={c.after} />}
              </div>
            ))}
          </div>
        </details>
      ))}
      <p className="px-1.5 py-2 text-[11.5px] text-soft">Files changed by a command are worked out from the command itself. Files that a generator, installer or git changed may be missing.</p>
    </div>
  );
}

export function Commands({ session, agent, revision, goTo }: Props) {
  const { value: commands, error } = useSaved<Command[]>(() => bridge.call('commands', session, agent), [session, agent, revision]);
  const [text, setText] = useState('');
  const [failedOnly, setFailedOnly] = useState(false);
  if (error) return <Note>{error}</Note>;
  if (!commands) return <Note>Reading commands…</Note>;
  if (!commands.length) return <Note>Claude did not run any commands in this session.</Note>;
  const shown = commands.filter((c) => (!failedOnly || c.failed) && c.text.toLowerCase().includes(text.toLowerCase()));
  return (
    <div data-testid="commands" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 px-3 py-1.5 text-[12px]">
        <input type="search" aria-label="Filter commands" placeholder="Filter commands" className="field w-56" value={text} onChange={(e) => setText(e.target.value)} />
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /> Failed only</label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {shown.map((c, i) => (
          <details key={i} className="group border-b border-line last:border-b-0">
            <summary className="flex h-[22px] cursor-default items-center gap-2 rounded px-1.5 hover:bg-raised">
              <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{c.text.split('\n')[0]}</span>
              {c.failed && <span className="text-[11px] text-alert">Failed</span>}
              <span onClick={(e) => e.preventDefault()}><Copy text={() => c.text} /></span>
            </summary>
            <div className="px-1.5 pb-1.5">
              <pre className="code rounded bg-raised px-2 py-1 whitespace-pre-wrap">{c.text}</pre>
              <button className="text-[11.5px] text-accent hover:underline" onClick={() => goTo(c.seq)}>See the output</button>
            </div>
          </details>
        ))}
        {!shown.length && <Note>No command matches.</Note>}
      </div>
    </div>
  );
}
