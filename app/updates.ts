// Asks GitHub once a day whether a newer version exists. Sends nothing about the user, and downloads nothing by itself.
import { app, net, shell } from 'electron';
import pkg from '../package.json' with { type: 'json' };
import { isNewer } from '../src/version.ts';
import type { Updates } from './api.ts';

const DAY = 24 * 60 * 60 * 1000, SOON = 15 * 60 * 1000;
/** "owner/name" of the public GitHub repository with the downloads. Until package.json names one, nothing is asked. */
const REPO: string = process.env.SESSIONKEEP_UPDATE_REPO ?? pkg.updateRepo;
const API = process.env.SESSIONKEEP_UPDATE_API ?? 'https://api.github.com';

export function updateChecker(changed: (u: Updates) => void) {
  let state: Updates = {};
  const check = async () => {
    const r = await net.fetch(`${API}/repos/${REPO}/releases/latest`, {
      headers: { 'User-Agent': 'Sessionkeep', Accept: 'application/vnd.github+json' }, credentials: 'omit', signal: AbortSignal.timeout(10_000),
    });
    // 404 means that nothing has been released yet.
    if (!r.ok && r.status !== 404) return;
    const latest = r.ok ? ((await r.json()) as { tag_name?: unknown; body?: unknown }) : {};
    const version = String(latest.tag_name ?? '').replace(/^v/, '');
    changed((state = isNewer(version, app.getVersion()) ? { available: { version, notes: String(latest.body ?? '').slice(0, 10_000) } } : {}));
  };
  // Often there is no connection yet just after the Mac starts, so a failed check is repeated sooner.
  const regular = (): void => void check().then(() => DAY, () => SOON).then((wait) => setTimeout(regular, wait).unref());
  return {
    get: () => state,
    start() {
      if (!REPO) return;
      regular();
    },
    /** The address is ours, never one that came from the reply. */
    download: () => (REPO ? shell.openExternal(`https://github.com/${REPO}/releases/latest`) : undefined),
  };
}
