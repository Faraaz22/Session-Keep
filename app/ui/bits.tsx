import { useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { bridge } from './bridge.ts';

const paths = {
  sidebar: 'M2 3h12v10H2zM6 3v10',
  find: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5 14 14',
  files: 'M4 2h5l3 3v9H4zM6.3 8h3.4M6.3 10.7h3.4',
  steps: 'M2.5 4.5h1M6 4.5h7.5M2.5 8h1M6 8h7.5M2.5 11.5h1M6 11.5h7.5',
  restore: 'M3 8a5 5 0 1 0 1.6-3.7M3 2.5v3h3',
  share: 'M8 10V2.5M5 5.300 8 2.300l3 3M5 7.500H3.500v6h9v-6H11',
  trash: 'M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.6 9h5.8l.6-9M7 7v4M9 7v4',
  gear: 'M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM8 1.8v1.9M8 12.3v1.9M1.8 8h1.9M12.3 8h1.9M3.6 3.6 5 5M11 11l1.4 1.4M3.6 12.4 5 11M11 5l1.4-1.4',
  close: 'M4 4l8 8M12 4l-8 8',
  download: 'M8 2.5v7.5M4.8 7 8 10.2 11.2 7M3 13h10',
};
export const Icon = ({ name, className = 'size-3.5' }: { name: keyof typeof paths; className?: string }) => (
  <svg aria-hidden viewBox="0 0 16 16" className={className}><path d={paths[name]} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
export const IconButton = ({ icon, label, text, className = 'icon-btn', ...rest }: { icon: keyof typeof paths; label: string; text?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button aria-label={label} title={label} className={text ? `${className} icon-text` : className} {...rest}><Icon name={icon} />{text && label}</button>
);

/** A castle with a keyhole. build/icons.cjs draws the same shape. */
export const Logo = ({ alert, className = 'size-3.5' }: { alert?: boolean; className?: string }) => (
  <svg aria-hidden viewBox="22 22 56 56" className={className}>
    <path fillRule="evenodd" fill="currentColor" d={alert ? 'M24 25h13v10h6.500V25h13v10H63V25h13v50H24zM46 41h8v17h-8zM46 62h8v8h-8z' : 'M24 25h13v10h6.500V25h13v10H63V25h13v50H24zM50 43a8 8 0 0 0-4 14.900L43 69h14l-3-11.100A8 8 0 0 0 50 43z'} />
  </svg>
);

export const tone = (hue: number) => ({ '--tone': hue }) as CSSProperties;

const KINDS: [RegExp, number][] = [
  [/^(Edit|Write|MultiEdit|NotebookEdit)$/, 150],
  [/^(Read|NotebookRead)$/, 245],
  [/^(Bash|BashOutput|KillShell|PowerShell)$/, 65],
  [/^(Grep|Glob|LS|WebSearch|WebFetch|ToolSearch)$/, 195],
  [/^(Agent|Task|Skill)/, 330],
  [/^mcp__/, 295],
];
export const toolTone = (name: string) => tone(KINDS.find(([k]) => k.test(name))?.[1] ?? 270);
/** "mcp__github__create_issue" reads better as "create_issue". */
export const toolName = (name: string) => name.replace(/^mcp__.+__/, '');

const HUES = [25, 60, 95, 145, 185, 225, 265, 300, 340];
/** The same project always gets the same colour. */
export const projectTone = (name: string) => tone(HUES[[...name].reduce((n, c) => (n * 31 + c.codePointAt(0)!) >>> 0, 7) % HUES.length]!);

export function Tabs<T extends string>({ label, value, onChange, items, children }: { label: string; value: T; onChange: (v: T) => void; items: [T, string, number?][]; children?: ReactNode }) {
  return (
    <div className="flex h-[27px] items-stretch gap-3.5 text-[12px]">
      <div role="tablist" aria-label={label} className="flex items-stretch gap-3.5">
        {items.map(([id, name, count]) => (
          <button key={id} role="tab" aria-selected={value === id} onClick={() => onChange(id)}
            className="border-b-2 border-transparent text-soft hover:text-ink aria-selected:border-accent aria-selected:font-medium aria-selected:text-ink">
            {name}{count !== undefined && <span className="ml-1 text-[11px] font-normal text-soft tabular-nums">{count.toLocaleString()}</span>}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

export function Copy({ text, className = '' }: { text: () => string | Promise<string>; className?: string }) {
  const [done, setDone] = useState(false);
  const run = async () => {
    await bridge.copy(await text());
    setDone(true);
    setTimeout(() => setDone(false), 1200);
  };
  return <button className={`rounded px-1 text-[11px] text-soft hover:text-ink ${className}`} onClick={() => void run()}>{done ? 'Copied' : 'Copy'}</button>;
}
