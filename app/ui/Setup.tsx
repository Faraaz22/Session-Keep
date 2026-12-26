import { useState, type FormEvent, type ReactNode } from 'react';
import logo from '../../build/logo.svg';
import { errorText, bridge } from './bridge.ts';

const Page = ({ title, children }: { title: string; children: ReactNode }) => (
  <main className="drag flex h-full items-center justify-center bg-paper p-10">
    <div className="w-[400px]">
      <img src={logo} alt="" className="-ml-2 mb-2 size-20" />
      <h1 className="mb-2 text-[19px] leading-tight font-semibold text-balance">{title}</h1>
      <div className="space-y-3 text-soft">{children}</div>
    </div>
  </main>
);

export function RecoveryKey({ value, onSaved }: { value: string; onSaved: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-4">
      <p data-testid="recovery-key" className="rounded-lg bg-raised p-4 text-center font-mono text-[15px] leading-relaxed text-ink select-text">{value}</p>
      <p>Keep it somewhere other than this Mac, such as a password manager. It is shown only once. </p>
      <div className="flex items-center justify-between gap-4">
        <label className="flex items-center gap-2 text-ink">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I've saved my recovery key
        </label>
        <button className="btn text-ink" onClick={() => void bridge.copy(value).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy key'}</button>
      </div>
      <button className="btn-main" disabled={!saved} onClick={onSaved}>Done</button>
    </div>
  );
}

export function Welcome() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const begin = async () => {
    setBusy(true);
    try {
      await bridge.call('setup');
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Page title="Keep every Claude Code session">
      <p>Claude Code deletes your sessions after 30 days by default. Sessionkeep saves a private, encrypted copy of your sessions and memory files on this Mac and keeps it up to date.</p>
      <p>No account is needed, nothing is uploaded, and your original sessions are never changed.</p>
      {error && <p className="text-alert">{error}</p>}
      <button className="btn-main" disabled={busy} onClick={() => void begin()}>Start protecting sessions</button>
    </Page>
  );
}

export function Recover() {
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await bridge.call('recover', key);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <Page title="Your archive is locked">
      <p>The key is missing from this Mac's Keychain. Enter your recovery key to unlock the archive.</p>
      <form className="space-y-4" onSubmit={(e) => void submit(e)}>
        <label className="block text-ink">
          Recovery key
          <input autoFocus value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} autoComplete="off"
            className="mt-1 w-full rounded-md border border-line bg-paper px-3 py-2 font-mono" />
        </label>
        {error && <p className="text-alert">{error}</p>}
        <button className="btn-main" disabled={!key.trim()}>Unlock archive</button>
      </form>
    </Page>
  );
}
