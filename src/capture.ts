import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { EVERY_PROJECT, INSTRUCTIONS, kindOf, mainFile, MEMORY, sessionKey, type Archive, type Manifest } from './archive.ts';
import { errorText, isMissing } from './files.ts';

const SESSION = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type Found = { projectDir: string; sessionId: string; paths: string[] };
export type ScanResult = { changed: Manifest[]; failures: string[]; notArchived: string[] };

/** Lists every session's files, including kinds Sessionkeep does not know. */
export function discover(claude: string): { sessions: Found[]; notArchived: string[]; failures: string[]; unlisted: Set<string> } {
  const root = join(claude, 'projects');
  const sessions = new Map<string, Found>();
  const notArchived: string[] = [];
  const failures: string[] = [];
  /** Folders we could not list: their files must not be mistaken for deleted ones. */
  const unlisted = new Set<string>();

  const add = (projectDir: string, sessionId: string, path: string) => {
    const key = sessionKey({ projectDir, sessionId });
    if (!sessions.has(key)) sessions.set(key, { projectDir, sessionId, paths: [] });
    sessions.get(key)!.paths.push(path);
  };
  const list = (projectDir: string, dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      if (!isMissing(e)) {
        unlisted.add(projectDir);
        failures.push(`${dir}: ${errorText(e)}`);
      }
      return [];
    }
  };
  const walk = (projectDir: string, sessionId: string, rel: string) => {
    for (const e of list(projectDir, join(root, projectDir, rel))) {
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(projectDir, sessionId, path);
      else if (e.isFile()) add(projectDir, sessionId, path);
      else notArchived.push(`${projectDir}/${path}`);
    }
  };

  // If the main folder itself is unreadable this throws, rather than reporting "all deleted".
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) {
      notArchived.push(project.name);
      continue;
    }
    for (const e of list(project.name, join(root, project.name))) {
      const id = e.name.replace(/\.jsonl$/, '');
      if (e.isFile() && e.name.endsWith('.jsonl') && SESSION.test(id)) add(project.name, id, e.name);
      else if (e.isDirectory() && SESSION.test(e.name)) walk(project.name, e.name, e.name);
      else if (e.isDirectory() && e.name === MEMORY) walk(project.name, MEMORY, MEMORY);
      else notArchived.push(`${project.name}/${e.name}`);
    }
  }
  return { sessions: [...sessions.values()], notArchived, failures, unlisted };
}

type Item = { projectDir: string; sessionId: string; files: { path: string; source: string }[]; canTellDeleted: boolean };

/** Saves whatever changed in one session or memory folder. */
function update(archive: Archive, item: Item, failures: string[]): Manifest | undefined {
  const key = sessionKey(item);
  if (archive.isDeleted(key)) return;
  const files = new Map(archive.sessions.get(key)?.files.map((f) => [f.path, f]));
  let dirty = false;
  for (const { path, source } of item.files) {
    const before = files.get(path);
    try {
      const now = lstatSync(source);
      if (before && !before.originalDeleted && (before.source ?? before).size === now.size && before.mtimeMs === now.mtimeMs) continue;
      files.set(path, archive.saveFile(source, path, before, kindOf(item) !== 'session'));
      dirty = true;
    } catch (e) {
      // A file that vanished mid-scan is handled as deleted next time.
      if (!isMissing(e)) failures.push(`${source}: ${errorText(e)}`);
    }
  }
  if (item.canTellDeleted) {
    const present = new Set(item.files.map((f) => f.path));
    for (const f of files.values())
      if (!present.has(f.path) && !f.originalDeleted) {
        files.set(f.path, { ...f, originalDeleted: true });
        dirty = true;
      }
  }
  if (!dirty) return;
  const next: Manifest = { format: 1, projectDir: item.projectDir, sessionId: item.sessionId, files: [...files.values()] };
  try {
    archive.commit(next);
    return next;
  } catch (e) {
    failures.push(`${key}: ${errorText(e)}`);
  }
}

/** Brings the archive up to date. One bad file never stops the others. */
export function scan(archive: Archive, claude: string, progress?: (done: number, total: number) => void): ScanResult {
  const { sessions, notArchived, failures, unlisted } = discover(claude);
  const changed: Manifest[] = [];
  const seen = new Map(sessions.map((s) => [sessionKey(s), s]));
  for (const m of archive.sessions.values())
    if (!seen.has(sessionKey(m)) && kindOf(m) !== 'instructions')
      seen.set(sessionKey(m), { projectDir: m.projectDir, sessionId: m.sessionId, paths: [] });

  let done = 0;
  for (const found of seen.values()) {
    progress?.(done++, seen.size);
    const next = update(archive, {
      ...found,
      files: found.paths.map((path) => ({ path, source: join(claude, 'projects', found.projectDir, path) })),
      canTellDeleted: !unlisted.has(found.projectDir),
    }, failures);
    if (next) changed.push(next);
  }
  return { changed, failures, notArchived };
}

const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage']);
const MAX_FOLDERS = 1000;

/** Finds CLAUDE.md files and rules. Looks two folders deep, and only inside a Git project. */
function instructionFiles(root: string): string[] {
  const names = (dir: string) => {
    try {
      return readdirSync(join(root, dir), { withFileTypes: true });
    } catch (e) {
      if (!dir) throw e;
      return [];
    }
  };
  const found: string[] = [];
  const rules = (dir: string, depth = 0) => {
    for (const e of names(dir)) {
      if (e.isFile() && e.name.endsWith('.md')) found.push(`${dir}/${e.name}`);
      else if (e.isDirectory() && depth < 4) rules(`${dir}/${e.name}`, depth + 1);
    }
  };
  let folders = 0;
  const walk = (dir: string, depth: number) => {
    if (++folders > MAX_FOLDERS) return;
    for (const e of names(dir)) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isFile() && (e.name === 'CLAUDE.md' || e.name === 'CLAUDE.local.md')) found.push(path);
      else if (e.isDirectory() && depth > 0 && !e.name.startsWith('.') && !SKIP.has(e.name)) walk(path, depth - 1);
    }
  };
  const isGit = names('').some((e) => e.name === '.git');
  walk('', isGit ? 2 : 0);
  for (const e of names('.claude')) if (e.isFile() && e.name === 'CLAUDE.md') found.push('.claude/CLAUDE.md');
  rules('.claude/rules');
  return found;
}

/** Saves the CLAUDE.md files of every project that has sessions, plus the user's own. */
export function scanInstructions(archive: Archive, claude: string, projects: { dir: string; path: string }[]): ScanResult {
  const changed: Manifest[] = [];
  const failures: string[] = [];
  const save = (projectDir: string, root: string, paths: () => string[]) => {
    let list: string[];
    try {
      list = paths();
    } catch (e) {
      // A moved project or disconnected drive says nothing about the files, so keep what we have.
      if (!isMissing(e)) failures.push(`${root}: ${errorText(e)}`);
      return;
    }
    const next = update(archive, {
      projectDir, sessionId: INSTRUCTIONS, canTellDeleted: true,
      files: list.map((path) => ({ path: `${INSTRUCTIONS}/${path}`, source: join(root, path) })),
    }, failures);
    if (next) changed.push(next);
  };
  for (const { dir, path } of projects) save(dir, path, () => instructionFiles(path));
  save(EVERY_PROJECT, claude, () => {
    const own = readdirSync(claude, { withFileTypes: true }).filter((e) => e.isFile() && e.name === 'CLAUDE.md').map((e) => e.name);
    const rules = (dir: string): string[] => {
      try {
        return readdirSync(join(claude, dir), { withFileTypes: true })
          .flatMap((e) => (e.isDirectory() ? rules(`${dir}/${e.name}`) : e.isFile() && e.name.endsWith('.md') ? [`${dir}/${e.name}`] : []));
      } catch {
        return [];
      }
    };
    return [...own, ...rules('rules')];
  });
  return { changed, failures, notArchived: [] };
}

export const isOriginalDeleted = (m: Manifest) =>
  kindOf(m) === 'session' ? mainFile(m)?.originalDeleted ?? true : m.files.every((f) => f.originalDeleted);
