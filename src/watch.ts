import { watch as fsWatch } from 'node:fs';
import { join } from 'node:path';
import type { Archive } from './archive.ts';
import { scan, scanInstructions, type ScanResult } from './capture.ts';
import { errorText } from './files.ts';
import type { SearchIndex } from './search-index.ts';

export type Health = { checkedAt: string; failures: string[]; notArchived: string[] };

/** One full pass: archive first, then index. Archiving never depends on the index. */
export function runOnce(archive: Archive, index: SearchIndex, claude: string, progress?: (done: number, total: number) => void): ScanResult {
  let result: ScanResult;
  try {
    result = scan(archive, claude, progress);
  } catch (e) {
    result = { changed: [], failures: [`could not read Claude's folder: ${errorText(e)}`], notArchived: [] };
  }
  result.failures.push(...index.sync(archive));
  // Sessions tell us where each project lives, so this comes after indexing them.
  const memory = scanInstructions(archive, claude, index.projectPaths());
  result.changed.push(...memory.changed);
  result.failures.push(...memory.failures);
  if (memory.changed.length) result.failures.push(...index.sync(archive));
  index.setMeta('health', { checkedAt: new Date().toISOString(), failures: result.failures, notArchived: result.notArchived } satisfies Health);
  return result;
}

/** Reacts to changes within about a second, with a regular full check as a safety net. */
export function watch(archive: Archive, index: SearchIndex, claude: string, report: (r: ScanResult) => void, { tidied = undefined as (() => void) | undefined, delay = 1000, fullCheck = 30_000, progress = undefined as ((done: number, total: number) => void) | undefined } = {}) {
  let wait = delay;
  let pending: NodeJS.Timeout | undefined;
  let watcher: ReturnType<typeof fsWatch> | undefined;
  const run = () => {
    clearTimeout(pending);
    pending = undefined;
    const began = performance.now();
    listen();
    try {
      report(runOnce(archive, index, claude, progress));
    } catch (e) {
      report({ changed: [], failures: [errorText(e)], notArchived: [] });
    }
    tidy();
    // Large archives take longer to check, so leave the Mac some room between passes.
    wait = Math.min(6000, Math.max(delay, (performance.now() - began) * 4));
  };
  /** Converts older saved files one at a time, leaving room for saving in between. */
  let tidying: NodeJS.Timeout | undefined;
  let converted = false;
  const tidy = () => {
    tidying ??= setTimeout(() => {
      tidying = undefined;
      try {
        if (archive.repackOne()) converted = true;
        else {
          if (converted) tidied?.();
          converted = false;
          return;
        }
      } catch {
        return; // the next pass tries again
      }
      tidy();
    }, 50);
  };
  const soon = () => {
    pending ??= setTimeout(run, wait);
  };
  const listen = () => {
    if (watcher) return;
    try {
      const w = fsWatch(join(claude, 'projects'), { recursive: true }, soon);
      w.on('error', () => {
        w.close();
        watcher = undefined;
      });
      watcher = w;
    } catch {} // the folder may not exist yet; the full check tries again
  };
  run();
  const timer = setInterval(run, fullCheck);
  return () => {
    clearInterval(timer);
    clearTimeout(pending);
    clearTimeout(tidying);
    watcher?.close();
  };
}
