import { useEffect, useState, type ReactNode } from 'react';
import { THEMES, type Appearance, type ClaudeLink, type Secret, type Settings, type Status, type Updates } from '../api.ts';
import { Copy, IconButton, Tabs, tone } from './bits.tsx';
import { errorText, plural, bridge, size } from './bridge.ts';
import { RecoveryKey } from './Setup.tsx';

export const isProtected = (s: Status) => s.phase === 'protecting' && !s.problems.length;
export function headline(s: Status): string {
  if (s.phase === 'stopped') return 'New messages are not being saved';
  if (s.phase === 'importing') return s.progress ? `Importing session ${s.progress.done + 1} of ${s.progress.total}` : 'Checking your sessions…';
  if (s.phase !== 'protecting') return 'Starting…';
  if (s.problems.length) return `${plural(s.problems.length, 'problem')} to look at`;
  return `${plural(s.sessions, 'session')}${s.memoryFiles ? `, ${plural(s.memoryFiles, 'memory file')}` : ''} protected`;
}

const Row = ({ title, detail, children }: { title: string; detail: ReactNode; children?: ReactNode }) => (
  <div className="flex items-start justify-between gap-6 border-t border-line py-1.5">
    <div className="min-w-0"><h2 className="font-medium">{title}</h2><div className="text-[12px] text-soft">{detail}</div></div>
    <div className="shrink-0">{children}</div>
  </div>
);
const List = ({ items }: { items: string[] }) => (
  <ul className="mt-1 max-h-40 overflow-y-auto rounded bg-raised px-2.5 py-1.5 text-[12px] break-words select-text">{items.map((p, i) => <li key={i}>{p}</li>)}</ul>
);

export function Protection({ start, updates, status, settings, setSettings, close, inset }: { start: SettingsTab; updates?: Updates; status: Status; settings?: Settings; setSettings: (s: Settings) => void; close: () => void; inset: boolean }) {
  const [check, setCheck] = useState<{ text: string; problems?: string[] }>();
  const [exported, setExported] = useState<{ text: string; problems?: string[] }>();
  const [key, setKey] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const restyle = (change: Partial<Appearance>) => void bridge.setAppearance(change).then(setSettings);

  const run = async (work: () => Promise<void>, fail: (text: string) => void) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      fail(errorText(e));
    }
    setBusy(false);
  };
  const verify = () => run(async () => {
    setCheck({ text: 'Checking every file…' });
    const r = await bridge.call('verify');
    setCheck({ text: `${plural(r.files, 'file')} checked, ${r.problems.length ? plural(r.problems.length, 'problem') : 'all intact'}.`, problems: r.problems });
  }, (text) => setCheck({ text }));
  const save = () => run(async () => {
    const folder = await bridge.chooseFolder('Choose a folder for the exported sessions. The copies are not encrypted.');
    if (!folder) return;
    setExported({ text: 'Exporting…' });
    const r = await bridge.call('exportAll', folder);
    setExported({ text: `Exported ${plural(r.files, 'file')} to ${folder}.`, problems: r.problems });
  }, (text) => setExported({ text }));
  const replaceKey = () => run(async () => {
    setKey(await bridge.call('newRecoveryKey'));
    setConfirming(false);
  }, setError);

  const [tab, setTab] = useState<SettingsTab>(start);
  const alert = status.phase === 'stopped' || status.problems.length > 0;

  return (
    <section className="flex h-full flex-col">
      <div className={`drag flex h-[34px] shrink-0 items-center justify-between border-b border-line pr-1.5 ${inset ? 'pl-[132px]' : 'pl-3'}`}>
        <h1 className="font-semibold">Settings</h1><IconButton icon="close" label="Close settings" onClick={close} />
      </div>
      <div className="shrink-0 border-b border-line px-3">
        <Tabs label="Settings" value={tab} onChange={setTab} items={[['protection', 'Protection'], ['claude', 'Connect Claude'], ['secrets', 'Secrets'], ['archive', 'Archive'], ['appearance', 'Appearance'], ['updates', 'About']]} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto"><div className="max-w-[640px] px-3 py-2.5">
        {tab === 'protection' && <>
          <h2 className={`text-[15px] font-semibold ${alert ? 'text-alert' : ''}`}>{headline(status)}</h2>
          <p className="mb-3 text-[12px] text-soft">
            {status.phase === 'stopped' ? `${errorText(status.message ?? '')} Sessionkeep keeps trying, and saved sessions are safe.`
              : status.checkedAt ? `Last checked at ${new Date(status.checkedAt).toLocaleTimeString()}. New messages are saved within seconds, even when this window is closed.` : 'This can take a moment the first time.'}
          </p>
          {status.problems.length > 0 && <div className="mb-3"><List items={status.problems} /></div>}
          <Row title="Saved history" detail={<>
            {size(status.bytes)} of original files, kept in {size(status.stored)} on disk{status.originalsDeleted > 0 && `, including ${plural(status.originalsDeleted, 'session')} that Claude Code no longer has`}.
            {status.notArchived.length > 0 && <details className="mt-1"><summary className="cursor-default">{plural(status.notArchived.length, 'other item')} in Claude's folder not saved</summary><List items={status.notArchived} /></details>}
          </>} />
          <Row title="Memory" detail={status.memoryFiles ? `${plural(status.memoryFiles, 'file')} saved: Claude's own notes, and the CLAUDE.md files in your projects. Older versions are kept from now on.`
            : "None yet. Claude's own notes and CLAUDE.md files are saved as soon as they appear."} />
          <Row title="Open at login" detail={settings?.canOpenAtLogin === false ? 'Available once Sessionkeep is installed as an app.' : 'Starts in the menu bar, so new sessions are always saved.'}>
            <input type="checkbox" aria-label="Open at login" className="mt-0.5 size-3.5" disabled={!settings?.canOpenAtLogin} checked={settings?.openAtLogin ?? false}
              onChange={(e) => void bridge.setOpenAtLogin(e.target.checked).then(setSettings)} />
          </Row>
        </>}

        {tab === 'claude' && <Connect />}

        {tab === 'secrets' && <Secrets ready={status.revision > 0} />}

        {tab === 'archive' && <>
          <Row title="Check the archive" detail={<>
            <span role="status">{check?.text ?? 'Opens every saved file and compares it with its saved fingerprint.'}</span>
            {check?.problems && check.problems.length > 0 && <List items={check.problems} />}
          </>}><button className="btn" disabled={busy || !status.revision} onClick={() => void verify()}>Check now</button></Row>
          <Row title="Export everything" detail={<>
            <span role="status">{exported?.text ?? "Saves readable copies in Claude Code's own format."}</span>
            {exported?.problems && exported.problems.length > 0 && <List items={exported.problems} />}
          </>}><button className="btn" disabled={busy || !status.revision} onClick={() => void save()}>Export…</button></Row>
          <Row title="Recovery key" detail={error ? error
            : confirming ? 'Your old recovery key will stop working. Create a new one?'
            : status.hasRecoveryKey ? 'You have one. It unlocks a copy of your archive folder on another Mac, or this one if its Keychain is reset. The key holds no sessions itself, so keep a backup of the folder too.'
            : 'Optional. This Mac unlocks your archive by itself. A recovery key unlocks a copy of your archive folder on another Mac, or this one if its Keychain is reset. It holds no sessions itself.'}>
            {!key && (confirming
              ? <div className="flex gap-2"><button className="btn" onClick={() => setConfirming(false)}>Cancel</button><button className="btn" disabled={busy} onClick={() => void replaceKey()}>Create new key</button></div>
              : <button className="btn" disabled={busy || !status.revision} onClick={() => (status.hasRecoveryKey ? setConfirming(true) : void replaceKey())}>{status.hasRecoveryKey ? 'Replace…' : 'Create key'}</button>)}
          </Row>
          {key && <div className="pb-3 text-soft"><RecoveryKey value={key} onSaved={() => setKey('')} /></div>}
          <Row title="Where it's kept" detail={<span className="break-all select-text">{settings?.archiveFolder}</span>}><button className="btn" onClick={() => void bridge.showArchive()}>Show in Finder</button></Row>
          {status.deleted.length > 0 && <Row title="Deleted sessions" detail={<>
            Sessionkeep won't save these again unless you allow it.
            <ul className="mt-1">{status.deleted.map((x) => (
              <li key={x.key} className="flex h-6 items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={x.key}>{x.key.split('/').at(-1)}</span>
                <span>{new Date(x.at).toLocaleDateString()}</span>
                <button className="text-accent hover:underline" onClick={() => void bridge.call('allowAgain', x.key)}>Allow again</button>
              </li>
            ))}</ul>
          </>} />}
        </>}

        {tab === 'appearance' && <>
          <Row title="Colours" detail={
            <div role="radiogroup" aria-label="Colour theme" className="mt-1 flex flex-wrap gap-1">
              {THEMES.map((t) => (
                <button key={t} role="radio" aria-checked={settings?.theme === t} data-theme={t} onClick={() => restyle({ theme: t })}
                  className="swatch flex h-[22px] items-center gap-1.5 rounded border border-line px-1.5 text-[11.5px] text-ink capitalize aria-checked:border-accent aria-checked:bg-mine">
                  <span aria-hidden className="size-3 rounded-full" />{t}
                </button>
              ))}
            </div>
          } />
          <Row title="Light or dark" detail="Match macOS follows your system setting.">
            <select aria-label="Light or dark" className="field" value={settings?.mode ?? 'system'} onChange={(e) => restyle({ mode: e.target.value as Appearance['mode'] })}>
              <option value="system">Match macOS</option><option value="light">Light</option><option value="dark">Dark</option>
            </select>
          </Row>
        </>}

        {tab === 'updates' && <Versions updates={updates} version={settings?.version} />}
      </div></div>
    </section>
  );
}

export type SettingsTab = 'protection' | 'claude' | 'secrets' | 'archive' | 'appearance' | 'updates';

/** Release notes are only ever shown as plain text. */
const Notes = ({ text }: { text: string }) => {
  const items = text.split('\n').flatMap((l) => /^\s*[-*] +(.+)/.exec(l)?.[1] ?? []);
  return items.length ? <ul className="list-disc space-y-0.5 pl-4 text-[12px] select-text">{items.map((t, i) => <li key={i}>{t}</li>)}</ul> : <p className="text-[12px] whitespace-pre-line text-soft select-text">{text.trim()}</p>;
};

function Versions({ updates, version }: { updates?: Updates; version?: string }) {
  const next = updates?.available;
  return (
    <div>
      {next && (
        <div className="mb-2 rounded bg-mine px-2.5 py-2">
          <div className="mb-1 flex items-center justify-between gap-6"><h2 className="font-semibold">Version {next.version} is available</h2><button className="btn-small" onClick={() => void bridge.downloadUpdate()}>Download</button></div>
          <Notes text={next.notes} />
          <p className="mt-1.5 text-[12px] text-soft">Open the download and drag Sessionkeep to Applications to replace this version. Your saved history isn't affected.</p>
        </div>
      )}
      <p data-testid="version">Version {version}</p>
      <button className="btn mt-3" onClick={() => void bridge.donate()}>Support Sessionkeep</button>
      <p className="mt-1 text-[12px] text-soft">Sessionkeep is free. A donation on GitHub helps keep it going.</p>
    </div>
  );
}

function Connect() {
  const [link, setLink] = useState<ClaudeLink>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  useEffect(() => void bridge.claudeLink().then(setLink), []);
  const connect = async (on: boolean) => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      setLink(await bridge.connectClaude(on));
      setNote(on ? 'Connected. Start a new Claude Code session to use it.' : 'Disconnected. Sessions already open keep it until they end.');
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  if (!link) return null;
  return (
    <div>
      <div className="flex items-start justify-between gap-6 pb-2">
        <div><h2 className="font-medium">Let Claude search your past sessions</h2>
          <p className="text-[12px] text-soft">Claude Code can look things up here by itself. Ask it something like "how did we fix the login timeout last month?"</p></div>
        <div className="flex shrink-0 gap-2">
          {link.state === 'other' && <button className="btn-small" disabled={busy || Boolean(link.problem)} onClick={() => void connect(true)}>Update</button>}
          {link.state === 'off' ? <button className="btn-small" disabled={busy || Boolean(link.problem)} onClick={() => void connect(true)}>{busy ? 'Connecting…' : 'Connect'}</button>
            : <button className="btn" disabled={busy || Boolean(link.problem)} onClick={() => void connect(false)}>Disconnect</button>}
        </div>
      </div>
      <p role="status" className="mb-2 rounded bg-raised px-2.5 py-1.5 text-[12px]">
        {error || link.problem ? <span className="text-alert">{error || link.problem}</span>
          : note || (link.state === 'on' ? 'Connected to Claude Code.' : link.state === 'other' ? 'Claude Code points to another copy of Sessionkeep. Update it to use this one.' : 'Not connected.')}
      </p>
      <Row title="What Claude can do" detail="Search, list and read saved sessions, and find which ones changed a file. It can't change, delete or restore anything, and it works even when this app is closed." />
      <Row title="What gets shared" detail="Nothing until Claude looks something up. What it reads then becomes part of that conversation and goes to Anthropic, like the rest of it. Likely passwords and keys are hidden, though unusual ones can be missed." />
      <Row title="Set it up yourself" detail={<code className="mt-1 block max-h-24 overflow-y-auto rounded bg-raised px-2 py-1 font-mono text-[11px] break-all select-text">{link.command}</code>}><Copy text={() => link.command} /></Row>
    </div>
  );
}

function Secrets({ ready }: { ready: boolean }) {
  const [found, setFound] = useState<(Secret & { titles: string[] })[]>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy('');
  };
  const look = () => run('Looking…', async () => {
    setNote('');
    setFound(await bridge.call('secrets'));
    setChosen(new Set());
    setShown({});
  });
  const drop = (ids: string[]) => {
    setFound((f) => f?.filter((s) => !ids.includes(s.id)));
    setChosen((c) => new Set([...c].filter((id) => !ids.includes(id))));
    setShown((s) => Object.fromEntries(Object.entries(s).filter(([id]) => !ids.includes(id))));
  };
  const remove = () => run('Removing…', async () => {
    const ids = [...chosen];
    await bridge.call('removeSecrets', ids);
    drop(ids);
    setConfirming(false);
    setNote(`Removed ${plural(ids.length, 'secret')} from Sessionkeep. Claude Code's own files still contain ${ids.length === 1 ? 'it' : 'them'}, so replace any key that is still in use.`);
  });
  const reveal = (id: string) => run('', async () => {
    if (id in shown) setShown(({ [id]: _, ...rest }) => rest);
    else {
      const value = await bridge.call('secretValue', id);
      setShown((s) => ({ ...s, [id]: value }));
    }
  });
  const pick = (id: string) => setChosen((c) => {
    const next = new Set(c);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <div>
      <div className="flex items-start justify-between gap-6 pb-2">
        <div><h2 className="font-medium">Passwords and keys in your history</h2>
          <p className="text-[12px] text-soft">Sessions often contain API keys and passwords. Sessionkeep can find likely ones on this Mac and remove those you choose. It never removes anything by itself.</p></div>
        <button className="btn-small" disabled={!ready || Boolean(busy)} onClick={() => void look()}>{busy === 'Looking…' ? busy : found ? 'Look again' : 'Look for secrets'}</button>
      </div>
      {note && <p role="status" className="mb-2 rounded bg-raised px-2.5 py-1.5 text-[12px]">{note}</p>}
      {error && <p className="mb-2 text-[12px] text-alert">{error}</p>}
      {found && !found.length && !note && <p role="status" className="border-t border-line py-2 text-soft">No likely secrets found. This check can miss unusual ones.</p>}
      {found && found.length > 0 && <>
        <div className="flex h-7 items-center gap-2 border-t border-line text-[12px]">
          <label className="flex flex-1 items-center gap-2"><input type="checkbox" checked={chosen.size === found.length} onChange={() => setChosen(chosen.size === found.length ? new Set() : new Set(found.map((s) => s.id)))} />{plural(found.length, 'likely secret')}</label>
          <button className="btn-danger" disabled={!chosen.size || Boolean(busy)} onClick={() => setConfirming(true)}>Remove {chosen.size || ''} selected…</button>
        </div>
        {confirming && chosen.size > 0 && (
          <div className="mb-1 flex items-center gap-2 rounded bg-raised px-2.5 py-1.5 text-[12px]">
            <p className="min-w-0 flex-1">Replace {plural(chosen.size, 'secret')} with "[removed secret]" in every saved session? This can't be undone. Claude Code's own files aren't changed.</p>
            <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
            <button className="btn-danger" disabled={Boolean(busy)} onClick={() => void remove()}>{busy || 'Remove for good'}</button>
          </div>
        )}
        <ul data-testid="secrets">{found.map((s) => (
          <li key={s.id} className="flex items-start gap-2 border-t border-line py-1 text-[12px]">
            <input type="checkbox" aria-label={`Select ${s.kind} ${s.preview}`} className="mt-1" checked={chosen.has(s.id)} onChange={() => pick(s.id)} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2"><span className="chip" style={tone(s.kind.startsWith('Password') ? 65 : 25)}>{s.kind}</span>
                <span className="min-w-0 truncate font-mono text-[11.5px]">{shown[s.id] === undefined ? s.preview : ''}</span></div>
              {shown[s.id] !== undefined && <p className="max-h-24 overflow-y-auto font-mono text-[11.5px] break-all select-text">{shown[s.id]}</p>}
              <p className="truncate text-[11.5px] text-soft" title={s.titles.join('\n')}>{plural(s.count, 'time')} in {s.titles[0]}{s.titles.length > 1 && ` and ${s.titles.length - 1} more`}</p>
            </div>
            <button className="text-accent hover:underline" onClick={() => void reveal(s.id)}>{shown[s.id] === undefined ? 'Show' : 'Hide'}</button>
            <button className="text-accent hover:underline" onClick={() => void run('', async () => { await bridge.call('ignoreSecret', s.id); drop([s.id]); })}>Not a secret</button>
          </li>
        ))}</ul>
      </>}
    </div>
  );
}
