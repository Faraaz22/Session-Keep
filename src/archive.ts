import { createHash } from 'node:crypto';
import {
  closeSync, existsSync, fstatSync, statSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fingerprint, open, seal, type Keys } from './crypto.ts';
import { errorText, isRunning, writeAtomic } from './files.ts';
import { EVERYTHING, type SidebarView } from './projects.ts';
import { CHUNK, pieces } from './pieces.ts';
import { Cleaner, findSecrets, preview, type Mark } from './secrets.ts';

/** How content is cut into pieces. Older layouts read the same way, and are converted because this one takes less space. */
const LAYOUT = 2;

export type FileVersion = {
  size: number; mtimeMs: number; sha256: string; chunks: string[]; savedAt: string; layout?: number;
  /** Set when secrets were removed: the size and fingerprint of the untouched original. */
  source?: { size: number; sha256: string };
};
/** Choices that cannot be rebuilt from Claude's files. */
type Library = {
  format: 1;
  removed: (Mark & { at: string })[];
  /** Fingerprints of things the user said are not secrets. */
  ignored: string[];
  /** Session keys that must not be archived again. */
  deleted: { key: string; at: string }[];
  /** True while a removal is under way, so an interrupted one is finished later. */
  busy: boolean;
  /** Kept here because project names should not be readable on disk. */
  sidebar?: SidebarView;
};
export type Secret = { id: string; kind: string; preview: string; count: number; sessions: string[] };
export type SavedFile = FileVersion & {
  /** Relative to the project folder, e.g. "<session>/tool-results/x.txt". */
  path: string;
  originalDeleted: boolean;
  /** Older copies, kept when a file was rewritten rather than extended. */
  previous: FileVersion[];
};
export type Manifest = { format: 1; projectDir: string; sessionId: string; files: SavedFile[] };

/** Besides sessions, each project can have Claude's own memory and the user's CLAUDE.md files. */
export const MEMORY = 'memory';
export const INSTRUCTIONS = 'instructions';
/** Stands in for a project folder for files that apply to every project. */
export const EVERY_PROJECT = 'every-project';
export type Kind = 'session' | 'memory' | 'instructions';
export const kindOf = (m: { sessionId: string }): Kind =>
  m.sessionId === MEMORY ? 'memory' : m.sessionId === INSTRUCTIONS ? 'instructions' : 'session';

export const sessionKey = (m: { projectDir: string; sessionId: string }) => `${m.projectDir}/${m.sessionId}`;
export const mainFile = (m: Manifest) => m.files.find((f) => f.path === `${m.sessionId}.jsonl`);

export class Archive {
  readonly sessions = new Map<string, Manifest>();
  /** Session lists that could not be read. While there are any, nothing is cleaned up. */
  readonly unreadable: string[] = [];
  readonly home: string;
  readonly keys: Keys;
  readonly #writer: boolean;
  readonly #refs = new Map<string, number>();
  #library: Library = { format: 1, removed: [], ignored: [], deleted: [], busy: false };
  #cleaner: Cleaner;
  readonly #lengths = new Map<string, number>();
  readonly #stored = new Map<string, number>();
  readonly #keepAsIs = new WeakSet<FileVersion>();

  constructor(home: string, keys: Keys, mode: 'read' | 'write' = 'read') {
    this.home = home;
    this.keys = keys;
    this.#writer = mode === 'write';
    this.#cleaner = new Cleaner(keys);
    if (this.#writer) {
      mkdirSync(this.#dir('objects'), { recursive: true, mode: 0o700 });
      mkdirSync(this.#dir('sessions'), { recursive: true, mode: 0o700 });
      this.#lock();
    }
    try {
      this.#load();
      if (this.#writer) {
        this.#removeLeftovers();
        if (this.#library.busy) this.#finishRemoval();
      }
    } catch (e) {
      this.close();
      throw e;
    }
  }

  #dir = (name: string) => join(this.home, 'archive', name);
  #chunkPath = (id: string) => join(this.#dir('objects'), id.slice(0, 2), `${id}.rcl`);
  #lockPath = () => join(this.home, 'writer.lock');

  /** Only one program may write at a time. */
  #lock() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        writeFileSync(this.#lockPath(), String(process.pid), { flag: 'wx', mode: 0o600 });
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const pid = Number(readFileSync(this.#lockPath(), 'utf8'));
        if (pid && pid !== process.pid && isRunning(pid)) throw new Error(`Sessionkeep is already archiving (process ${pid})`);
        rmSync(this.#lockPath(), { force: true });
      }
    }
    throw new Error('could not lock the archive');
  }

  close() {
    if (!this.#writer) return;
    try {
      if (readFileSync(this.#lockPath(), 'utf8') === String(process.pid)) rmSync(this.#lockPath());
    } catch {}
  }

  #libraryPath = () => join(this.#dir(''), 'library.rcl');
  #loadLibrary() {
    if (!existsSync(this.#libraryPath())) return;
    try {
      this.#library = JSON.parse(open(this.keys.archive, 'library', readFileSync(this.#libraryPath())).toString()) as Library;
    } catch (e) {
      // Going on would save deleted sessions and removed secrets again.
      throw new Error(`the list of deleted items could not be read (${errorText(e)})`);
    }
    this.#cleaner = new Cleaner(this.keys, this.#library.removed);
  }
  #saveLibrary(change: Partial<Library>) {
    const next = { ...this.#library, ...change };
    writeAtomic(this.#libraryPath(), seal(this.keys.archive, 'library', Buffer.from(JSON.stringify(next))));
    this.#library = next;
    if (change.removed) this.#cleaner = new Cleaner(this.keys, next.removed);
  }

  #load() {
    this.#loadLibrary();
    if (!existsSync(this.#dir('sessions'))) return;
    for (const name of readdirSync(this.#dir('sessions'))) {
      if (!name.endsWith('.rcl')) continue;
      try {
        const id = name.slice(0, -4);
        const data = open(this.keys.archive, `session:${id}`, readFileSync(join(this.#dir('sessions'), name)));
        const manifest = JSON.parse(data.toString()) as Manifest;
        this.sessions.set(sessionKey(manifest), manifest);
        this.#count(manifest, 1);
      } catch (e) {
        this.unreadable.push(errorText(e));
      }
    }
  }

  #count(m: Manifest, by: 1 | -1) {
    for (const f of m.files)
      for (const v of [f, ...f.previous])
        for (const id of v.chunks) this.#refs.set(id, (this.#refs.get(id) ?? 0) + by);
  }

  /** Clears pieces left by an interrupted save. Never runs if any session list is unreadable. */
  #removeLeftovers() {
    for (const name of readdirSync(this.#dir('sessions')))
      if (name.includes('.tmp-')) rmSync(join(this.#dir('sessions'), name));
    if (this.unreadable.length) return;
    for (const sub of readdirSync(this.#dir('objects')))
      if (/^[0-9a-f]{2}$/.test(sub))
        for (const name of readdirSync(join(this.#dir('objects'), sub)))
          if (!this.#refs.get(name.slice(0, 64))) rmSync(join(this.#dir('objects'), sub, name));
  }

  #saveChunk(data: Buffer): string {
    const id = fingerprint(this.keys, 'chunk', data);
    const path = this.#chunkPath(id);
    if (existsSync(path)) return id;
    mkdirSync(join(this.#dir('objects'), id.slice(0, 2)), { recursive: true, mode: 0o700 });
    writeAtomic(path, seal(this.keys.archive, `chunk:${id}`, data));
    if (!this.readChunk(id).equals(data)) throw new Error('a saved piece did not match after writing');
    return id;
  }

  readChunk(id: string): Buffer {
    const data = open(this.keys.archive, `chunk:${id}`, readFileSync(this.#chunkPath(id)));
    this.#lengths.set(id, data.length);
    return data;
  }

  /** Part of a file, without opening pieces that are known to lie outside it. */
  readRange(file: FileVersion, from: number, to: number): Buffer {
    const found: Buffer[] = [];
    let at = 0;
    for (const id of file.chunks) {
      if (at >= to) break;
      const known = this.#lengths.get(id);
      if (known !== undefined && at + known <= from) {
        at += known;
        continue;
      }
      const data = this.readChunk(id);
      found.push(data.subarray(Math.max(0, from - at), Math.max(0, to - at)));
      at += data.length;
    }
    return Buffer.concat(found);
  }

  /** What the saved pieces take on disk. */
  storedBytes(): number {
    let total = 0;
    for (const id of this.#refs.keys()) {
      let n = this.#stored.get(id);
      if (n === undefined) {
        n = statSync(this.#chunkPath(id), { throwIfNoEntry: false })?.size ?? 0;
        this.#stored.set(id, n);
      }
      total += n;
    }
    return total;
  }

  /**
   * Converts one file saved by an older version to the current layout. Returns false when none is left.
   * The new pieces are checked against the original's fingerprint, and only then are the old ones deleted.
   */
  repackOne(): boolean {
    if (this.unreadable.length) return false;
    for (const m of this.sessions.values())
      for (const f of m.files)
        for (const v of [f, ...f.previous]) {
          if (v.layout === LAYOUT || this.#keepAsIs.has(v)) continue;
          try {
            const now = this.#store(this.read(v));
            if (now.sha256 !== v.sha256 || now.size !== v.size) throw new Error('the converted copy did not match');
            const swap = <T extends FileVersion>(x: T): T => (x === v ? { ...x, chunks: now.chunks, layout: LAYOUT } : x);
            this.commit({ ...m, files: m.files.map((x) => ({ ...swap(x), previous: x.previous.map(swap) })) });
          } catch {
            this.#keepAsIs.add(v); // damaged or no space: leave it alone, the archive check reports damage
          }
          return true;
        }
    return false;
  }

  *read(file: FileVersion): Generator<Buffer> {
    for (const id of file.chunks) yield this.readChunk(id);
  }

  /** Splits content into pieces and saves them. */
  #store(parts: Iterable<Buffer>): Pick<FileVersion, 'size' | 'sha256' | 'chunks' | 'layout'> {
    const hash = createHash('sha256');
    let size = 0;
    const whole = function* () {
      for (const part of parts) {
        hash.update(part);
        size += part.length;
        yield part;
      }
    };
    const chunks: string[] = [];
    for (const piece of pieces(whole())) chunks.push(this.#saveChunk(piece));
    return { size, sha256: hash.digest('hex'), chunks, layout: LAYOUT };
  }

  /** Copies the file as it is now. The original is only ever opened for reading. */
  saveFile(source: string, path: string, before?: SavedFile, keepEveryVersion = false): SavedFile {
    const fd = openSync(source, 'r');
    try {
      const { size, mtimeMs } = fstatSync(fd);
      const known = before && (before.source ?? before);
      const hash = createHash('sha256');
      let start = known?.size === 0 ? createHash('sha256').digest('hex') : undefined;
      const original = function* () {
        for (let offset = 0; offset < size; ) {
          const want = Math.min(CHUNK, size - offset);
          const buf = Buffer.allocUnsafe(want);
          let got = 0;
          while (got < want) {
            const n = readSync(fd, buf, got, want - got, offset + got);
            if (n === 0) throw new Error('the file shrank while it was being read');
            got += n;
          }
          if (known && known.size > offset && known.size <= offset + want)
            start = hash.copy().update(buf.subarray(0, known.size - offset)).digest('hex');
          hash.update(buf);
          offset += want;
          yield buf;
        }
      };
      let cuts = 0;
      const saved = this.#store(this.#cleaner.active ? this.#cleaner.clean(original(), () => cuts++) : original());
      const now: FileVersion = {
        ...saved, mtimeMs, savedAt: new Date().toISOString(),
        ...(cuts ? { source: { size, sha256: hash.digest('hex') } } : {}),
      };
      const extends_ = known !== undefined && start === known.sha256 && (!keepEveryVersion || size === known.size);
      const replace = !before || extends_ || now.sha256 === before.sha256;
      const previous = before?.previous ?? [];
      return { path, ...now, originalDeleted: false, previous: replace ? previous : [...previous, versionOf(before)] };
    } finally {
      closeSync(fd);
    }
  }

  /** Pieces are already on disk, so the list never points at missing data. */
  commit(next: Manifest) {
    const key = sessionKey(next);
    const old = this.sessions.get(key);
    const id = fingerprint(this.keys, 'session', key);
    writeAtomic(join(this.#dir('sessions'), `${id}.rcl`), seal(this.keys.archive, `session:${id}`, Buffer.from(JSON.stringify(next))));
    this.sessions.set(key, next);
    this.#count(next, 1);
    if (!old) return;
    this.#release(old);
  }

  /** Deletes pieces that nothing uses any more. */
  #release(old: Manifest) {
    this.#count(old, -1);
    if (this.unreadable.length) return;
    for (const f of old.files)
      for (const v of [f, ...f.previous])
        for (const chunk of v.chunks)
          if (this.#refs.get(chunk) === 0) {
            this.#refs.delete(chunk);
            this.#stored.delete(chunk);
            rmSync(this.#chunkPath(chunk), { force: true });
          }
  }

  #checkRemovable() {
    if (this.unreadable.length) throw new Error('part of the archive cannot be read, so nothing can be removed safely. Check the archive first');
  }
  isDeleted = (key: string) => this.#library.deleted.some((d) => d.key === key);
  get deleted(): readonly { key: string; at: string }[] {
    return this.#library.deleted;
  }

  /** Removes a session for good. The choice is saved first, so a crash cannot bring it back. */
  delete(key: string) {
    this.#checkRemovable();
    if (!this.sessions.has(key)) throw new Error('this session is no longer in the archive');
    this.#saveLibrary({ deleted: [...this.#library.deleted, { key, at: new Date().toISOString() }], busy: true });
    this.#finishRemoval();
  }
  /** Lets a deleted session be archived again, if Claude Code still has it. */
  allowAgain(key: string) {
    this.#saveLibrary({ deleted: this.#library.deleted.filter((d) => d.key !== key) });
  }

  get sidebar(): SidebarView {
    return this.#library.sidebar ?? EVERYTHING;
  }
  setSidebar(sidebar: SidebarView) {
    this.#saveLibrary({ sidebar });
  }

  /** Everything that looks like a secret, most frequent first. */
  secrets(): (Secret & { value: string })[] {
    const all = new Map<string, Secret & { value: string }>();
    const ids = new Map<string, string>();
    for (const [key, m] of this.sessions)
      for (const f of m.files)
        for (const v of [f, ...f.previous])
          for (const { kind, value } of findSecrets(this.read(v))) {
            if (!ids.has(value)) ids.set(value, this.#cleaner.mark(value).id);
            const id = ids.get(value)!;
            if (this.#library.ignored.includes(id)) continue;
            const s = all.get(id) ?? { id, kind, preview: preview(kind, value), count: 0, sessions: [], value };
            s.count++;
            if (!s.sessions.includes(key)) s.sessions.push(key);
            all.set(id, s);
          }
    return [...all.values()].sort((a, b) => Number(a.kind === 'Password or token') - Number(b.kind === 'Password or token') || b.count - a.count);
  }
  ignoreSecret(id: string) {
    this.#saveLibrary({ ignored: [...new Set([...this.#library.ignored, id])] });
  }
  /** Replaces the given secrets everywhere, and remembers them so they are not saved again. */
  removeSecrets(values: string[]) {
    this.#checkRemovable();
    const at = new Date().toISOString();
    const known = new Set(this.#library.removed.map((m) => m.id));
    const marks = values.map((v) => ({ ...this.#cleaner.mark(v), at })).filter((m) => !known.has(m.id));
    this.#saveLibrary({ removed: [...this.#library.removed, ...marks], busy: true });
    this.#finishRemoval();
  }

  #finishRemoval() {
    if (this.unreadable.length) return;
    for (const { key } of this.#library.deleted) {
      const m = this.sessions.get(key);
      if (!m) continue;
      rmSync(join(this.#dir('sessions'), `${fingerprint(this.keys, 'session', key)}.rcl`), { force: true });
      this.sessions.delete(key);
      this.#release(m);
    }
    if (this.#cleaner.active)
      for (const m of [...this.sessions.values()]) {
        let changed = false;
        const clean = <T extends FileVersion>(v: T): T => {
          let cuts = 0;
          for (const _ of this.#cleaner.clean(this.read(v), () => cuts++));
          if (!cuts) return v;
          changed = true;
          return { ...v, ...this.#store(this.#cleaner.clean(this.read(v), () => {})), source: v.source ?? { size: v.size, sha256: v.sha256 } };
        };
        const files = m.files.map((f) => ({ ...clean(f), previous: f.previous.map(clean) }));
        if (changed) this.commit({ ...m, files });
      }
    this.#saveLibrary({ busy: false });
  }

  /** Decrypts every file and compares it with the fingerprint of the original. */
  verify(): { files: number; bytes: number; problems: string[] } {
    let files = 0, bytes = 0;
    const problems = [...this.unreadable];
    for (const m of this.sessions.values())
      for (const f of m.files)
        for (const v of [f, ...f.previous]) {
          files++;
          bytes += v.size;
          try {
            const hash = createHash('sha256');
            for (const part of this.read(v)) hash.update(part);
            if (hash.digest('hex') !== v.sha256) throw new Error('content does not match the original');
          } catch (e) {
            problems.push(`${m.projectDir}/${f.path}: ${errorText(e)}`);
          }
        }
    return { files, bytes, problems };
  }

  find(idOrPrefix: string): Manifest {
    const hits = [...this.sessions.values()].filter((m) => kindOf(m) === 'session' && m.sessionId.startsWith(idOrPrefix));
    if (!idOrPrefix || !hits.length) throw new Error(`no session starts with "${idOrPrefix}"`);
    if (hits.length > 1) throw new Error(`"${idOrPrefix}" matches ${hits.length} sessions. Use more characters`);
    return hits[0]!;
  }
}

const versionOf = ({ size, mtimeMs, sha256, chunks, savedAt, layout, source }: FileVersion): FileVersion =>
  ({ size, mtimeMs, sha256, chunks, savedAt, ...(layout ? { layout } : {}), ...(source ? { source } : {}) });
