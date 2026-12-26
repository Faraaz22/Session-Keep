import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { Archive, Manifest } from './archive.ts';

/** Follows links in the part of the path that already exists. */
function realPath(path: string): string {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync(full);
  const parent = dirname(full);
  return parent === full ? full : join(realPath(parent), full.slice(parent.length));
}

/** Exports are for keeping elsewhere, so they never go into Claude's own folder. */
export function refuseRealClaude(target: string) {
  const real = realPath(join(homedir(), '.claude')).toLowerCase();
  const wanted = realPath(target).toLowerCase();
  if (wanted === real || wanted.startsWith(real + sep))
    throw new Error("this is Claude Code's own folder. Choose a different one");
}

const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

/**
 * Writes saved files under <target>/projects. Never replaces an existing file: with keepExisting,
 * files that are already there and identical are left alone, and anything else stops the restore.
 */
export function restore(archive: Archive, m: Manifest, target: string, { keepExisting = false } = {}): string[] {
  const root = resolve(target, 'projects', m.projectDir);
  let plan = m.files.map((file) => ({ file, path: resolve(root, file.path) }));
  const there = new Set<string>();
  for (const { file, path } of plan) {
    if (!path.startsWith(root + sep)) throw new Error('the archive contains an unsafe path');
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (found && keepExisting && found.isFile() && digest(path) === file.sha256) there.add(path);
    else if (found) throw new Error(`nothing was restored, because this file already exists: ${path}`);
  }
  plan = plan.filter((p) => !there.has(p.path));
  const done: string[] = [];
  try {
    for (const { file, path } of plan) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = `${path}.sessionkeep-${process.pid}`;
      try {
        const fd = openSync(tmp, 'wx', 0o600);
        try {
          for (const part of archive.read(file)) for (let off = 0; off < part.length; ) off += writeSync(fd, part, off);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        if (digest(tmp) !== file.sha256)
          throw new Error(`${file.path} did not match the original`);
        linkSync(tmp, path); // fails if the file appeared in the meantime
        done.push(path);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
  } catch (e) {
    for (const path of done) rmSync(path, { force: true });
    throw e;
  }
  return done;
}
