import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { EVERY_PROJECT, kindOf, sessionKey, type Archive, type Kind, type Manifest, type SavedFile } from './archive.ts';
import { isOriginalDeleted } from './capture.ts';
import { readSession, type Conversation } from './parse.ts';

const SCHEMA = 5;
/** Longer outputs are indexed at both ends only. The archive keeps all of it. */
const END = 8000;

export type Hit = { key: string; kind: Kind; sessionId: string; title: string; project: string; end: string | null; originalDeleted: boolean; message: number | null; agent: string | null; excerpt: string; text?: string };
export type FileUse = { key: string; sessionId: string; title: string; project: string; end: string | null; edited: number; message: number | null; agent: string | null };
export type Row = { key: string; kind: Kind; sessionId: string; title: string; project: string; end: string | null; originalDeleted: number; messages: number; path: string | null };
/** `text` also returns the whole part that matched best. */
export type Filters = { project?: string; since?: string; limit?: number; text?: boolean };

const STOP = new Set('a an and are as at be but by can did do does for from had has have how i in is it its me my not of on or so that the then there this to was we were what when where which who why with you your'.split(' '));
export function searchWords(question: string): string[] {
  const words = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])];
  const useful = words.filter((w) => !STOP.has(w));
  return useful.length ? useful : words;
}
const WEIGHT: Record<string, number> = { title: 1.5, text: 1, file: 1, tool_call: 0.7, tool_result: 0.4, thinking: 0.4, other: 0.2 };

export class SearchIndex {
  readonly #db: Database.Database;

  constructor(home: string, key: Buffer, mode: 'read' | 'write' = 'write') {
    if (mode === 'write') mkdirSync(join(home, 'index'), { recursive: true, mode: 0o700 });
    const path = join(home, 'index', 'index.db');
    this.#db = new Database(path, { readonly: mode === 'read' });
    try {
      this.#db.pragma(`cipher='sqlcipher'`);
      this.#db.pragma(`key="x'${key.toString('hex')}'"`);
      if (mode === 'write') {
        this.#db.pragma('journal_mode=WAL');
        this.#db.pragma('foreign_keys=ON');
        this.#db.pragma('secure_delete=ON');
      }
      const version = this.#db.pragma('user_version', { simple: true });
      if (version === 0 && mode === 'write') this.#create();
      else if (version !== SCHEMA) throw new Error('the index is from another version');
    } catch (e) {
      this.#db.close();
      throw new Error(`could not open the search index (${e instanceof Error ? e.message : e}). Run "rebuild-index"`);
    }
  }

  static remove(home: string) {
    for (const end of ['', '-wal', '-shm']) rmSync(join(home, 'index', `index.db${end}`), { force: true });
  }
  static exists = (home: string) => existsSync(join(home, 'index', 'index.db'));

  #create() {
    this.#db.transaction(() => this.#db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE projects (id INTEGER PRIMARY KEY, dir TEXT UNIQUE NOT NULL, name TEXT NOT NULL, path TEXT);
      CREATE TABLE sessions (
        id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, session_id TEXT NOT NULL,
        project_id INTEGER NOT NULL REFERENCES projects(id), title TEXT NOT NULL,
        start TEXT, end TEXT, branch TEXT, original_deleted INTEGER NOT NULL, signature TEXT NOT NULL);
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY, session INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, agent TEXT, role TEXT NOT NULL, time TEXT, alternate INTEGER NOT NULL);
      CREATE INDEX messages_session ON messages(session);
      CREATE TABLE blocks (
        id INTEGER PRIMARY KEY, session INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        message INTEGER REFERENCES messages(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, tool TEXT, text TEXT NOT NULL, shortened INTEGER NOT NULL, file TEXT, line INTEGER);
      CREATE INDEX blocks_session ON blocks(session);
      CREATE INDEX blocks_message ON blocks(message);
      CREATE TABLE files_touched (session INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, path TEXT NOT NULL, action TEXT NOT NULL);
      CREATE INDEX files_session ON files_touched(session);
      CREATE VIRTUAL TABLE search USING fts5(text, content='blocks', content_rowid='id', tokenize='porter unicode61');
      CREATE TRIGGER blocks_add AFTER INSERT ON blocks BEGIN INSERT INTO search(rowid, text) VALUES (new.id, new.text); END;
      CREATE TRIGGER blocks_del AFTER DELETE ON blocks BEGIN INSERT INTO search(search, rowid, text) VALUES ('delete', old.id, old.text); END;
      PRAGMA user_version = ${SCHEMA};
    `))();
  }

  close() {
    this.#db.close();
  }
  setMeta(key: string, value: unknown) {
    this.#db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run(key, JSON.stringify(value));
  }
  getMeta<T>(key: string): T | undefined {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row && JSON.parse(row.value);
  }

  /** Indexes whatever differs from the archive, so an interrupted run repairs itself. */
  sync(archive: Archive): string[] {
    const have = new Map((this.#db.prepare('SELECT key, signature FROM sessions').all() as { key: string; signature: string }[]).map((r) => [r.key, r.signature]));
    const failures: string[] = [];
    for (const key of have.keys()) if (!archive.sessions.has(key)) this.#db.prepare('DELETE FROM sessions WHERE key = ?').run(key);
    for (const [key, m] of archive.sessions) {
      const signature = m.files.map((f) => `${f.path}:${f.sha256}:${f.originalDeleted}`).join('|');
      if (have.get(key) === signature) continue;
      try {
        this.#put(archive, m, signature);
      } catch (e) {
        failures.push(`${key}: could not index (${e instanceof Error ? e.message : e})`);
      }
    }
    return failures;
  }

  #put(archive: Archive, m: Manifest, signature: string) {
    const { main, subagents } = readSession(archive, m);
    const db = this.#db;
    db.transaction(() => {
      db.prepare('DELETE FROM sessions WHERE key = ?').run(sessionKey(m));
      const cwd = main?.cwd ?? null;
      const project = db.prepare(`INSERT INTO projects (dir, name, path) VALUES (?, ?, ?)
        ON CONFLICT(dir) DO UPDATE SET name = CASE WHEN projects.path IS NULL THEN excluded.name ELSE projects.name END,
        path = coalesce(projects.path, excluded.path) RETURNING id`)
        .get(m.projectDir, cwd ? basename(cwd) : m.projectDir === EVERY_PROJECT ? 'Every project' : m.projectDir, cwd) as { id: number };
      const title = main?.title || 'Untitled session';
      const session = db.prepare(`INSERT INTO sessions (key, kind, session_id, project_id, title, start, end, branch, original_deleted, signature)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(sessionKey(m), kindOf(m), m.sessionId, project.id, title, main?.start ?? null, main?.end ?? null, main?.branch ?? null, Number(isOriginalDeleted(m)), signature).lastInsertRowid;
      const addBlock = db.prepare('INSERT INTO blocks (session, message, kind, tool, text, shortened, file, line) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      const addMessage = db.prepare('INSERT INTO messages (session, seq, agent, role, time, alternate) VALUES (?, ?, ?, ?, ?, ?)');
      const addFile = db.prepare('INSERT INTO files_touched VALUES (?, ?, ?)');
      addBlock.run(session, null, 'title', null, title, 0, null, null);

      const addConversation = (c: Conversation, agent: string | null) => {
        c.messages.forEach((msg, i) => {
          const message = addMessage.run(session, i + 1, agent, msg.role, msg.time ?? null, Number(msg.alternate)).lastInsertRowid;
          for (const b of msg.blocks) {
            const output = b.outputFile && m.files.find((f) => basename(f.path) === b.outputFile);
            // Past searches by Claude would otherwise crowd out what they found.
            const { text, shortened } = b.kind === 'tool_result' && b.tool?.startsWith('mcp__sessionkeep__') ? { text: '', shortened: true } : output ? ends(archive, output) : shorten(b.text);
            addBlock.run(session, message, b.kind, b.tool ?? null, text, Number(shortened), c.path, b.line);
          }
        });
        for (const f of c.filesTouched) {
          addFile.run(session, f.path, f.action);
          addBlock.run(session, null, 'file', null, f.path, 0, null, null);
        }
      };
      if (main) addConversation(main, null);
      for (const s of subagents) addConversation(s.conversation, basename(s.conversation.path, '.jsonl'));
    })();
  }

  /** After a removal: drops leftovers of deleted text from the index file itself. */
  compact() {
    this.#db.exec(`INSERT INTO search(search) VALUES ('optimize')`);
    this.#db.exec('VACUUM');
    this.#db.pragma('wal_checkpoint(TRUNCATE)');
  }

  projectPaths(): { dir: string; path: string }[] {
    return this.#db.prepare('SELECT dir, path FROM projects WHERE path IS NOT NULL').all() as { dir: string; path: string }[];
  }

  list(): Row[] {
    return this.#db.prepare(`SELECT s.key, s.kind, s.session_id sessionId, s.title, p.name project, p.path, s.end, s.original_deleted originalDeleted,
      (SELECT count(*) FROM messages WHERE session = s.id) messages
      FROM sessions s JOIN projects p ON p.id = s.project_id ORDER BY s.end DESC`).all() as Row[];
  }

  /** Sessions that read or edited a file, newest first, with the last place each one did. */
  filesUsed(path: string, limit = 20): FileUse[] {
    return this.#db.prepare(`SELECT s.key, s.session_id sessionId, s.title, p.name project, s.end, max(f.action = 'edited') edited,
      (SELECT m.seq FROM blocks b JOIN messages m ON m.id = b.message WHERE b.session = s.id AND b.kind = 'tool_call' AND instr(b.text, f.path) ORDER BY b.tool IN ('Edit', 'Write', 'MultiEdit', 'NotebookEdit') DESC, b.id DESC LIMIT 1) message,
      (SELECT m.agent FROM blocks b JOIN messages m ON m.id = b.message WHERE b.session = s.id AND b.kind = 'tool_call' AND instr(b.text, f.path) ORDER BY b.tool IN ('Edit', 'Write', 'MultiEdit', 'NotebookEdit') DESC, b.id DESC LIMIT 1) agent
      FROM files_touched f JOIN sessions s ON s.id = f.session JOIN projects p ON p.id = s.project_id
      WHERE instr(lower(f.path), lower(?)) GROUP BY s.id ORDER BY s.end DESC LIMIT ?`).all(path, limit) as FileUse[];
  }

  /** Ranks sessions by how many of the question's words they contain, favouring rarer words. */
  search(question: string, { project, since, limit = 10, text = false }: Filters = {}): Hit[] {
    const terms = searchWords(question).map((w) => `"${w}"${w.length > 3 ? '*' : ''}`);
    if (!terms.length) return [];
    const where = `(@project IS NULL OR p.name = @project COLLATE NOCASE) AND (@since IS NULL OR s.end >= @since)`;
    const args = { project: project ?? null, since: since ?? null };
    const total = (this.#db.prepare('SELECT count(*) n FROM sessions').get() as { n: number }).n;
    const perTerm = this.#db.prepare(`SELECT b.session, b.kind, count(*) n FROM search JOIN blocks b ON b.id = search.rowid
      JOIN sessions s ON s.id = b.session JOIN projects p ON p.id = s.project_id
      WHERE search MATCH @term AND ${where} GROUP BY b.session, b.kind`);
    const scores = new Map<number, number>();
    for (const term of terms) {
      const best = new Map<number, number>();
      for (const r of perTerm.all({ ...args, term }) as { session: number; kind: string; n: number }[])
        best.set(r.session, Math.max(best.get(r.session) ?? 0, (WEIGHT[r.kind] ?? 0.2) * (1 + 0.1 * Math.log(r.n))));
      const rarity = Math.log(1 + total / (best.size || 1));
      for (const [session, weight] of best) scores.set(session, (scores.get(session) ?? 0) + weight * rarity);
    }
    const info = this.#db.prepare(`SELECT s.key, s.kind, s.session_id sessionId, s.title, p.name project, s.end, s.original_deleted originalDeleted
      FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ?`);
    const excerpt = this.#db.prepare(`SELECT m.seq message, m.agent, b.text, snippet(search, 0, '[', ']', '…', 24) excerpt
      FROM search JOIN blocks b ON b.id = search.rowid LEFT JOIN messages m ON m.id = b.message
      WHERE search MATCH ? AND b.session = ?
      ORDER BY bm25(search) * CASE WHEN b.message IS NULL THEN 0.1 WHEN b.kind = 'text' THEN 1 ELSE 0.5 END LIMIT 1`);
    return [...scores].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => {
      const row = info.get(id) as Omit<Hit, 'message' | 'agent' | 'excerpt'>;
      const best = excerpt.get(terms.join(' OR '), id) as Pick<Hit, 'message' | 'agent' | 'excerpt' | 'text'>;
      if (!text) delete best.text;
      return { ...row, ...best, originalDeleted: Boolean(row.originalDeleted) };
    });
  }
}

const shorten = (text: string) =>
  text.length <= END * 2 ? { text, shortened: false } : { text: `${text.slice(0, END)}\n…\n${text.slice(-END)}`, shortened: true };

/** Reads only as much of a large output as gets indexed. */
function ends(archive: Archive, f: SavedFile) {
  if (f.chunks.length <= 2) return shorten(Buffer.concat([...archive.read(f)]).toString('utf8'));
  const collect = (ids: string[], front: boolean) => {
    let all: Buffer = Buffer.alloc(0);
    for (const id of ids) {
      const next = archive.readChunk(id);
      all = Buffer.concat(front ? [all, next] : [next, all]);
      if (all.length >= END * 4) break; // enough, even if every character takes 4 bytes
    }
    return all.toString('utf8');
  };
  const first = collect(f.chunks, true).slice(0, END);
  const last = collect(f.chunks.toReversed(), false).slice(-END);
  return { text: `${first}\n…\n${last}`, shortened: true };
}
