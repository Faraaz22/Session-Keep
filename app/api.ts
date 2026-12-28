import type { Kind } from '../src/archive.ts';
import type { Secret } from '../src/archive.ts';
import type { Hit, Row } from '../src/search-index.ts';
import type { Block, By, Message } from '../src/parse.ts';
import type { Turn } from '../src/turns.ts';
import type { SidebarView } from '../src/projects.ts';

export type { Hit, Row, Secret, SidebarView, Turn };
/** The same as in src/archive.ts, which the window cannot load. */
export const EVERY_PROJECT = 'every-project';

/** What the window shows about archiving. "stopped" means new messages are not being saved. */
export type Status = {
  phase: 'starting' | 'needs-setup' | 'needs-key' | 'importing' | 'protecting' | 'stopped';
  message?: string;
  progress?: { done: number; total: number };
  sessions: number;
  memoryFiles: number;
  originalsDeleted: number;
  bytes: number;
  /** What the archive takes on disk. */
  stored: number;
  checkedAt?: string;
  problems: string[];
  notArchived: string[];
  /** Goes up whenever saved sessions change, so the window knows to refresh. */
  revision: number;
  hasRecoveryKey: boolean;
  deleted: { key: string; at: string }[];
};

export type FileRef = [key: string, agent: string | undefined, line: number, part: number, item: number];
export type ViewBlock = Block & { clipped: boolean };
export type Command = { seq: number; text: string; failed: boolean; time?: string };
/** For a change made by a terminal command, `command` is what ran. `agent` is set when a subagent made it. */
export type FileChange = { seq: number; agent?: string; time?: string; failed: boolean; before: string; after: string; cut: boolean; by?: By; command?: string };
export type FileChanges = { path: string; added: number; removed: number; changes: FileChange[] };

export type ViewMessage = Omit<Message, 'blocks'> & { seq: number; blocks: ViewBlock[] };
export type SessionView = {
  /** The terminal command that continues this session in Claude Code. */
  resume: string;
  key: string;
  kind: Kind;
  sessionId: string;
  title: string;
  cwd?: string;
  branch?: string;
  start?: string;
  end?: string;
  originalDeleted: boolean;
  agent?: string;
  total: number;
  /** Only the requested part of the conversation. */
  from: number;
  messages: ViewMessage[];
  subagents: { id: string; description?: string; toolUseId?: string }[];
  filesEdited: number;
  commands: number;
  turns: Turn[];
};

/** Calls the window can make. The engine answers all of them. */
export type EngineApi = {
  setup(): void;
  recover(key: string): void;
  newRecoveryKey(): string;
  sessions(): Row[];
  sidebar(): SidebarView;
  setSidebar(view: SidebarView): void;
  search(question: string, project?: string): Hit[];
  session(key: string, agent: string | undefined, from: number, count: number): SessionView;
  block(key: string, agent: string | undefined, line: number, part: number): { text: string; cut: boolean };
  /** One picture or attached file, straight from the archive. */
  attached(...where: FileRef): { name: string; type: string; data: Uint8Array };
  /** An older copy of a memory file, counted from the oldest. */
  commands(key: string, agent: string | undefined): Command[];
  changes(key: string, agent: string | undefined): FileChanges[];
  memoryVersion(key: string, path: string, version: number): string;
  find(key: string, agent: string | undefined, text: string): number[];
  verify(): { files: number; bytes: number; problems: string[] };
  /** Values are never sent with the list. The window asks for one only when the user wants to see it. */
  secrets(): (Secret & { titles: string[] })[];
  secretValue(id: string): string;
  removeSecrets(ids: string[]): void;
  ignoreSecret(id: string): void;
  deleteSession(key: string): void;
  allowAgain(key: string): void;
  /** Without a folder, gives the session back to Claude Code itself. */
  restore(key: string, target?: string): { files: number; command: string };
  exportAll(target: string): { files: number; problems: string[] };
  /** The chat as one web page, with likely secrets hidden. */
  share(key: string): { title: string; html: string };
};
export type EngineCall = keyof EngineApi;
export const ENGINE_CALLS: EngineCall[] = ['setup', 'recover', 'newRecoveryKey', 'sessions', 'sidebar', 'setSidebar', 'search', 'session', 'block', 'attached', 'memoryVersion', 'find', 'commands', 'changes', 'secrets', 'secretValue', 'removeSecrets', 'ignoreSecret', 'deleteSession', 'allowAgain', 'verify', 'restore', 'exportAll', 'share'];

export const THEMES = ['petrol', 'forest', 'cobalt', 'plum', 'clay', 'graphite'] as const;
export type Appearance = { theme: (typeof THEMES)[number]; mode: 'system' | 'light' | 'dark' };
export type MenuItem = 'focus-search' | 'find' | 'sidebar' | 'steps' | 'settings';
export type Settings = Appearance & { openAtLogin: boolean; canOpenAtLogin: boolean; version: string; archiveFolder: string };
/** `ready` is false until there is a public place to ask. */
export type Updates = { available?: { version: string; notes: string } };
/** "other" means Claude Code is set up for a different copy of the app, such as one that has moved. */
export type ClaudeLink = { state: 'on' | 'off' | 'other'; command: string; problem?: string };
export type Bridge = {
  call<K extends EngineCall>(name: K, ...args: Parameters<EngineApi[K]>): Promise<ReturnType<EngineApi[K]>>;
  status(): Promise<Status>;
  onStatus(fn: (s: Status) => void): () => void;
  settings(): Promise<Settings>;
  setOpenAtLogin(on: boolean): Promise<Settings>;
  setAppearance(change: Partial<Appearance>): Promise<Settings>;
  onMenu(name: MenuItem, fn: () => void): () => void;
  chooseFolder(title: string): Promise<string | undefined>;
  claudeLink(): Promise<ClaudeLink>;
  connectClaude(on: boolean): Promise<ClaudeLink>;
  updates(): Promise<Updates>;
  onUpdates(fn: (u: Updates) => void): () => void;
  downloadUpdate(): Promise<void>;
  /** Opens the donation page in the browser. */
  donate(): Promise<void>;
  openPdf(...where: FileRef): Promise<void>;
  /** False when the user cancels. */
  saveFile(...where: FileRef): Promise<boolean>;
  /** Saves the chat as a web page. Gives the file's path, or nothing when the user cancels. */
  shareSession(key: string): Promise<string | undefined>;
  copy(text: string): Promise<void>;
  openLink(url: string): Promise<void>;
  showArchive(): Promise<void>;
};
