import { basename } from 'node:path';
import { filesWritten } from './written.ts';
import { kindOf, mainFile, type Archive, type Manifest, type SavedFile } from './archive.ts';

/** A file changed by a terminal command. What changed is known only when the command contains the whole file. */
export type By = 'written' | 'changed' | 'deleted';
export type Block = {
  kind: 'text' | 'thinking' | 'tool_call' | 'tool_result' | 'other';
  text: string;
  /** Where it came from: line in the saved file, and position within that record. */
  line: number;
  part: number;
  tool?: string;
  toolUseId?: string;
  isError?: boolean;
  /** Set when the full output is in its own file. */
  outputFile?: string;
  /** Pictures inside this block. from and to are the bytes of the saved file that hold the record. */
  images?: { type: string; item: number }[];
  /** Attached files, such as PDFs. */
  files?: { name: string; type: string; size: number; item: number }[];
  from?: number;
  to?: number;
  /** For edits: what was replaced, and with what. */
  changes?: { path: string; before: string; after: string; by?: By }[];
};
export type Message = {
  role: 'user' | 'assistant' | 'tool' | 'summary' | 'divider' | 'memory';
  time?: string;
  /** For memory files only. */
  file?: { path: string; deleted: boolean; versions: { savedAt: string }[] };
  blocks: Block[];
  /** True when the user went back and took the conversation another way. */
  alternate: boolean;
};
export type Conversation = {
  path: string;
  title?: string;
  cwd?: string;
  branch?: string;
  start?: string;
  end?: string;
  messages: Message[];
  filesTouched: { path: string; action: 'read' | 'edited' }[];
  /** Record types this version does not know. They are safe in the archive. */
  unknown: Record<string, number>;
  badLines: number[];
};

type Json = Record<string, any>;

const HIDDEN = new Set([
  'ai-title', 'custom-title', 'summary', 'attachment', 'file-history-snapshot', 'file-history-delta', 'last-prompt', 'queue-operation',
  'progress', 'system', 'call-started', 'data-flow-records', 'api-request-route', 'session-owner', 'atis-latch',
  'api-request', 'api-request-blob', 'api-request-shape', 'tools-used', 'cost-state', 'derived-from',
]);
const FILE_TOOLS: Record<string, 'read' | 'edited'> = { Read: 'read', Edit: 'edited', MultiEdit: 'edited', Write: 'edited', NotebookEdit: 'edited' };
/** Context added by the editor or Claude Code, not typed by the user. */
const INJECTED = /<(system-reminder|ide_opened_file|ide_selection)>[\s\S]*?<\/\1>/g;

export function* lines(parts: Iterable<Buffer>): Generator<{ text: string; complete: boolean; from: number; to: number }> {
  let rest: Buffer[] = [];
  let begin = 0, before = 0;
  for (const part of parts) {
    let from = 0;
    for (let nl; (nl = part.indexOf(10, from)) !== -1; from = nl + 1) {
      rest.push(part.subarray(from, nl));
      yield { text: Buffer.concat(rest).toString('utf8'), complete: true, from: begin, to: before + nl };
      begin = before + nl + 1;
      rest = [];
    }
    if (from < part.length) rest.push(part.subarray(from));
    before += part.length;
  }
  if (rest.length) yield { text: Buffer.concat(rest).toString('utf8'), complete: false, from: begin, to: before };
}

function changesOf(tool: string, input: Json | undefined, cwd?: string): Block['changes'] {
  if (tool === 'Bash' && typeof input?.command === 'string') {
    const files = filesWritten(input.command, cwd);
    return files.length ? files.map((f) => ({ path: f.path, before: '', after: f.content ?? '', by: f.deleted ? 'deleted' : f.content === undefined ? 'changed' : 'written' })) : undefined;
  }
  const path = input?.file_path ?? input?.notebook_path;
  if (typeof path !== 'string') return;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  if (tool === 'Write') return [{ path, before: '', after: text(input!.content) }];
  if (tool === 'NotebookEdit') return [{ path, before: '', after: text(input!.new_source) }];
  if (tool === 'Edit') return [{ path, before: text(input!.old_string), after: text(input!.new_string) }];
  if (tool === 'MultiEdit' && Array.isArray(input!.edits))
    return input!.edits.map((e: Json) => ({ path, before: text(e?.old_string), after: text(e?.new_string) }));
}

const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

const resultText = (content: unknown): string =>
  typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((c) => (c?.type === 'text' ? c.text : `[${c?.type ?? 'unknown'}]`)).join('\n')
  : '';

/** Only plain picture formats. SVG can contain code. */
const PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const isPicture = (c: Json | undefined) => c?.type === 'image' && c.source?.type === 'base64' && PICTURES.has(c.source.media_type) && typeof c.source.data === 'string';
const picturesIn = (content: unknown) =>
  (Array.isArray(content) ? content : []).flatMap((c: Json, item) => (isPicture(c) ? [{ type: String(c.source.media_type), item }] : []));

/** Where a file sits, when it is not one of the parts of a tool result. */
const WHOLE = 0, IN_RESULT = -1, MENTIONED = -2;
export type Attached = { name: string; type: string; data: Buffer };
const last = (path: unknown) => String(path ?? '').split(/[\\/]/).at(-1) || '';

/** A PDF or text file added to a message. */
function documentOf(c: Json | undefined): Attached | undefined {
  const { source, title } = c?.type === 'document' ? c : {};
  if (typeof source?.data !== 'string' || (source.type !== 'base64' && source.type !== 'text')) return;
  const type = String(source.media_type ?? 'application/octet-stream');
  return { name: last(title) || (type === 'application/pdf' ? 'Document.pdf' : 'Attachment.txt'), type, data: Buffer.from(source.data, source.type === 'text' ? 'utf8' : 'base64') };
}
/** A file as Claude Code's own tools and @ mentions record it. */
function toolFileOf(kind: unknown, file: Json | undefined, name?: unknown): Attached | undefined {
  const called = last(name ?? file?.filePath);
  if (kind === 'text' && typeof file?.content === 'string') return { name: called || 'File.txt', type: 'text/plain', data: Buffer.from(file.content) };
  if (typeof file?.base64 !== 'string') return;
  if (kind === 'pdf') return { name: called || 'Document.pdf', type: 'application/pdf', data: Buffer.from(file.base64, 'base64') };
  if (kind === 'image' && PICTURES.has(file.type)) return { name: called || 'Image', type: file.type, data: Buffer.from(file.base64, 'base64') };
}

/** Takes one picture or file out of its saved record. */
export function attachedIn(record: string, part: number, item: number): Attached | undefined {
  const r: Json = JSON.parse(record);
  if (item === MENTIONED) return toolFileOf(r.attachment?.content?.type, r.attachment?.content?.file, r.attachment?.filename);
  if (item === IN_RESULT) return toolFileOf(r.toolUseResult?.type, r.toolUseResult?.file);
  const block = r.message?.content?.[part];
  const c = block?.type === 'tool_result' ? block.content?.[item] : item === WHOLE ? block : undefined;
  return isPicture(c) ? { name: 'Image', type: c!.source.media_type, data: Buffer.from(c!.source.data, 'base64') } : documentOf(c);
}

const describe = (f: Attached | undefined, item: number) => (f ? [{ name: f.name, type: f.type, size: f.data.length, item }] : []);
/** The name, and the words of a text file, so both can be searched. */
const fileText = (f: Attached) => `Attached file: ${f.name}${f.type.startsWith('text/') ? `\n${f.data.toString('utf8')}` : ''}`;

export function toBlocks(record: Json, line: number): Block[] {
  const content = record.message?.content;
  if (typeof content === 'string') return [{ kind: 'text', text: content.replace(INJECTED, '').trim(), line, part: 0 }];
  if (!Array.isArray(content)) return [];
  return content.map((c: Json, part): Block => {
    const at = { line, part };
    switch (c?.type) {
      case 'text':
        return { kind: 'text', text: String(c.text ?? '').replace(INJECTED, '').trim(), ...at };
      case 'thinking':
        return { kind: 'thinking', text: String(c.thinking ?? ''), ...at };
      case 'tool_use':
        return {
          kind: 'tool_call', tool: String(c.name), toolUseId: c.id, ...at, changes: changesOf(String(c.name), c.input, record.cwd),
          text: Object.entries(c.input ?? {}).map(([k, v]) => `${k}: ${show(v)}`).join('\n'),
        };
      case 'tool_result': {
        const saved = record.toolUseResult?.persistedOutputPath;
        const files = (Array.isArray(c.content) ? c.content : []).flatMap((x: Json, item: number) => describe(documentOf(x), item));
        if (!files.length && record.toolUseResult?.type === 'pdf') files.push(...describe(toolFileOf('pdf', record.toolUseResult.file), IN_RESULT));
        return {
          kind: 'tool_result', toolUseId: c.tool_use_id, isError: c.is_error === true, text: resultText(c.content), ...at,
          ...(typeof saved === 'string' ? { outputFile: basename(saved) } : {}),
          ...(files.length ? { files } : {}),
          ...(picturesIn(c.content).length ? { images: picturesIn(c.content) } : {}),
        };
      }
      case 'image':
        return { kind: 'other', text: '[image]', ...at, ...(isPicture(c) ? { images: [{ type: c.source.media_type, item: 0 }] } : {}) };
      case 'document': {
        const file = documentOf(c);
        return { kind: 'other', text: file ? fileText(file) : '[document]', ...at, ...(file ? { files: describe(file, WHOLE) } : {}) };
      }
      default:
        return { kind: 'other', text: `[${c?.type ?? 'unknown'}]`, ...at };
    }
  });
}

/** Nothing for a reader to see: empty thinking, or text that was only injected context. */
export const isEmpty = (b: Block) => (b.kind === 'text' || b.kind === 'thinking') && !b.text;

type Entry = { uuid?: string; parent?: string; group?: string; message: Message };

export function parse(path: string, parts: Iterable<Buffer>): Conversation {
  const c: Conversation = { path, messages: [], filesTouched: [], unknown: {}, badLines: [] };
  const entries: Entry[] = [];
  const parents = new Map<string, string | undefined>();
  const replies = new Map<string, Message>();
  const tools = new Map<string, string>();
  const touched = new Map<string, 'read' | 'edited'>();
  let aiTitle: string | undefined, customTitle: string | undefined;
  let n = 0;

  for (const { text, complete, from, to } of lines(parts)) {
    const line = ++n;
    if (!text.trim()) continue;
    let r: Json;
    try {
      r = JSON.parse(text);
      if (r === null || typeof r !== 'object') throw new Error();
    } catch {
      if (complete) c.badLines.push(line); // an unfinished last line is still being written
      continue;
    }
    if (typeof r.timestamp === 'string') {
      c.start ??= r.timestamp;
      c.end = r.timestamp;
    }
    c.cwd ??= r.cwd;
    c.branch = r.gitBranch ?? c.branch;
    if (r.type === 'ai-title') aiTitle = r.aiTitle;
    if (r.type === 'custom-title') customTitle = r.customTitle;

    const parent = r.parentUuid ?? r.logicalParentUuid ?? undefined;
    if (r.uuid) parents.set(r.uuid, parent);

    if (r.type === 'system' && r.subtype === 'compact_boundary') {
      const message: Message = {
        role: 'divider', time: r.timestamp, alternate: false,
        blocks: [{ kind: 'other', text: 'Earlier messages were summarized here', line, part: 0 }],
      };
      c.messages.push(message);
      entries.push({ uuid: r.uuid, parent, message });
      continue;
    }
    if (r.type === 'attachment' && r.attachment?.type === 'file') {
      // A file mentioned with @ comes right after the message that mentions it.
      const file = toolFileOf(r.attachment.content?.type, r.attachment.content?.file, r.attachment.filename);
      const message = entries.findLast((e) => e.uuid === parent)?.message ?? c.messages.at(-1);
      if (file && message)
        message.blocks.push({ kind: 'other', line, part: 0, from, to, ...(file.type.startsWith('image/')
          ? { text: '[image]', images: [{ type: file.type, item: MENTIONED }] } : { text: fileText(file), files: describe(file, MENTIONED) }) });
      continue;
    }
    if (r.type !== 'user' && r.type !== 'assistant') {
      if (!HIDDEN.has(r.type)) c.unknown[String(r.type)] = (c.unknown[String(r.type)] ?? 0) + 1;
      continue;
    }
    if (r.isMeta) {
      // Hidden from the conversation, but a PDF that Claude read can arrive this way.
      const message = c.messages.at(-1);
      if (message && !message.blocks.some((b) => b.files))
        message.blocks.push(...toBlocks(r, line).filter((b) => b.kind === 'other' && b.files).map((b) => ({ ...b, from, to })));
      continue;
    }
    const blocks = toBlocks(r, line).filter((b) => !isEmpty(b));
    for (const b of blocks) {
      if (b.images || b.files) Object.assign(b, { from, to });
      if (b.kind === 'other' && b.text !== '[image]' && !b.files) c.unknown[`block ${b.text}`] = (c.unknown[`block ${b.text}`] ?? 0) + 1;
      if (b.kind === 'tool_call' && b.toolUseId) tools.set(b.toolUseId, b.tool!);
      if (b.kind === 'tool_result' && b.toolUseId) b.tool = tools.get(b.toolUseId);
      if (b.kind === 'tool_call' && FILE_TOOLS[b.tool!]) {
        const input = r.message.content[b.part].input;
        const file = input?.file_path ?? input?.notebook_path;
        if (typeof file === 'string' && touched.get(file) !== 'edited') touched.set(file, FILE_TOOLS[b.tool!]!);
      } else for (const f of b.changes ?? []) touched.set(f.path, 'edited');
    }

    const group: string | undefined = r.type === 'assistant' ? r.message?.id : undefined;
    let message = group ? replies.get(group) : undefined;
    if (message) message.blocks.push(...blocks);
    else {
      const role = r.type === 'assistant' ? 'assistant'
        : r.isCompactSummary ? 'summary'
        : blocks.length && blocks.every((b) => b.kind === 'tool_result') ? 'tool'
        : 'user';
      message = { role, time: r.timestamp, blocks, alternate: false };
      if (group) replies.set(group, message);
      c.messages.push(message);
    }
    entries.push({ uuid: r.uuid, parent, group, message });
  }

  markAlternates(entries, parents);
  c.messages = c.messages.filter((m) => m.blocks.length);
  c.filesTouched = [...touched].map(([p, action]) => ({ path: p, action }));
  const first = c.messages.find((m) => m.role === 'user')?.blocks.find((b) => b.kind === 'text')?.text;
  c.title = customTitle ?? aiTitle ?? first?.split('\n')[0]?.slice(0, 80);
  return c;
}

/**
 * Follows parent links back from the last message. Anything not reached belongs to a path the user
 * abandoned. It is only labelled, never removed.
 */
function markAlternates(entries: Entry[], parents: Map<string, string | undefined>) {
  const byUuid = new Map(entries.flatMap((e, i) => (e.uuid ? [[e.uuid, i] as const] : [])));
  const active = new Set<Message>();
  const visited = new Set<string>();
  for (let i = entries.length - 1; i >= 0; ) {
    let at: string | undefined = entries[i]!.uuid;
    let earliest = i;
    active.add(entries[i]!.message);
    while (at && !visited.has(at)) {
      visited.add(at);
      const index = byUuid.get(at);
      if (index !== undefined) {
        active.add(entries[index]!.message);
        earliest = Math.min(earliest, index);
      }
      at = parents.get(at);
    }
    // The chain can stop early, for example at a summary. Carry on from the message before it.
    i = earliest - 1;
  }
  // Parallel tool calls branch off the main chain but still belong to it.
  const calls = new Set<string>();
  for (const m of active) for (const b of m.blocks) if (b.kind === 'tool_call' && b.toolUseId) calls.add(b.toolUseId);
  for (const { message: m } of entries)
    m.alternate = !active.has(m) && !m.blocks.some((b) => b.kind === 'tool_result' && calls.has(b.toolUseId!));
}

export type Session = { main?: Conversation; subagents: { conversation: Conversation; info: Json }[] };

/** Shows each memory file as one entry, newest first. */
function readMemory(archive: Archive, m: Manifest): Conversation {
  const files = [...m.files].sort((a, b) => b.mtimeMs - a.mtimeMs);
  const times = files.map((f) => new Date(f.mtimeMs).toISOString());
  return {
    path: m.sessionId, title: kindOf(m) === 'memory' ? "Claude's memory" : 'CLAUDE.md files',
    start: times.at(-1), end: times[0], filesTouched: [], unknown: {}, badLines: [],
    messages: files.map((f, i): Message => ({
      role: 'memory', time: times[i], alternate: false,
      file: { path: f.path.slice(m.sessionId.length + 1), deleted: f.originalDeleted, versions: f.previous.map((v) => ({ savedAt: v.savedAt })) },
      blocks: [{ kind: 'text', text: Buffer.concat([...archive.read(f)]).toString('utf8'), line: i + 1, part: 0 }],
    })),
  };
}

export function readSession(archive: Archive, m: Manifest): Session {
  if (kindOf(m) !== 'session') return { main: readMemory(archive, m), subagents: [] };
  const load = (f: SavedFile) => parse(f.path, archive.read(f));
  const main = mainFile(m);
  const subagents = m.files
    .filter((f) => f.path.startsWith(`${m.sessionId}/subagents/`) && f.path.endsWith('.jsonl'))
    .map((f) => {
      const meta = m.files.find((x) => x.path === f.path.replace(/\.jsonl$/, '.meta.json'));
      let info: Json = {};
      try {
        if (meta) info = JSON.parse(Buffer.concat([...archive.read(meta)]).toString()) ?? {};
      } catch {}
      return { conversation: load(f), info };
    });
  return { ...(main ? { main: load(main) } : {}), subagents };
}

/** Recounts the raw records and compares them with the rebuilt conversation. */
export function checkSession(archive: Archive, m: Manifest): { messages: number; blocks: number; problems: string[]; notes: string[] } {
  const session = readSession(archive, m);
  const problems: string[] = [];
  const notes: string[] = [];
  let messages = 0, blocks = 0;
  const callIds = new Set<string>();
  for (const c of [session.main, ...session.subagents.map((s) => s.conversation)]) {
    if (!c) continue;
    const found = new Map<string, number>();
    const results: string[] = [];
    for (const msg of c.messages) {
      messages++;
      for (const b of msg.blocks) {
        blocks++;
        found.set(`${b.line}:${b.part}`, (found.get(`${b.line}:${b.part}`) ?? 0) + 1);
        if (b.kind === 'tool_call' && b.toolUseId) callIds.add(b.toolUseId);
        if (b.kind === 'tool_result' && b.toolUseId) results.push(b.toolUseId);
        if (b.outputFile && !m.files.some((f) => basename(f.path) === b.outputFile))
          problems.push(`${c.path}:${b.line} points to a missing output file`);
      }
    }
    let n = 0, hidden = 0;
    for (const { text } of lines(archive.read(m.files.find((f) => f.path === c.path)!))) {
      n++;
      let r: Json;
      try {
        r = JSON.parse(text);
      } catch {
        continue;
      }
      if (r?.type !== 'user' && r?.type !== 'assistant') continue;
      if (r.isMeta) {
        hidden++;
        continue;
      }
      const content = r.message?.content;
      const raw: unknown[] = Array.isArray(content) ? content : content === undefined ? [] : [content];
      const parsed = toBlocks(r, n);
      raw.forEach((_, part) => {
        const times = found.get(`${n}:${part}`) ?? 0;
        if (parsed[part] && isEmpty(parsed[part])) return;
        if (times !== 1) problems.push(`${c.path}:${n} part ${part} appears ${times} times`);
      });
    }
    const orphans = results.filter((id) => !callIds.has(id)).length;
    if (orphans) problems.push(`${c.path}: ${orphans} tool results without a matching call`);
    if (c.badLines.length) problems.push(`${c.path}: unreadable lines ${c.badLines.slice(0, 5).join(', ')}`);
    if (hidden) notes.push(`${hidden} internal messages hidden`);
    for (const [type, count] of Object.entries(c.unknown)) notes.push(`${count} × unknown ${type}`);
  }
  for (const s of session.subagents)
    if (s.info.toolUseId && !callIds.has(s.info.toolUseId)) problems.push(`${s.conversation.path}: subagent not linked to its call`);
  return { messages, blocks, problems, notes };
}
