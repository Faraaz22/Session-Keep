// Connects Claude Code to Sessionkeep, using Claude Code's own "mcp add" command so its settings stay valid.
import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import type { ClaudeLink } from './api.ts';

const run = promisify(execFile);
const NAME = 'sessionkeep';
const KEEP = ['SESSIONKEEP_HOME', 'SESSIONKEEP_KEY_FILE'];

/** This same app, started without a window. */
const server = () => ({
  command: process.execPath, args: [join(__dirname, 'cli.cjs'), 'mcp'],
  env: { ELECTRON_RUN_AS_NODE: '1', ...Object.fromEntries(KEEP.flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))) } as Record<string, string>,
});
const quote = (s: string) => (/^[\w./=:-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);
const addArgs = () => {
  const s = server();
  return ['mcp', 'add', NAME, '--scope', 'user', ...Object.entries(s.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), '--', s.command, ...s.args];
};

const works = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
/** Apps don't get the terminal's PATH, so look in the usual places, then inside code editors. */
function findClaude(): string | undefined {
  const home = homedir();
  const usual = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), join(home, '.local/bin'), join(home, '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'];
  const inEditors = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf'].flatMap((editor) => {
    const dir = join(home, editor, 'extensions');
    try {
      return readdirSync(dir).filter((n) => n.startsWith('anthropic.claude-code-'))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((n) => join(dir, n, 'resources/native-binary'));
    } catch {
      return [];
    }
  });
  return [...usual, ...inEditors].map((dir) => join(dir, 'claude')).find(works);
}

export function claudeLink(): ClaudeLink {
  const command = ['claude', ...addArgs()].map(quote).join(' ');
  let saved: { command?: string; args?: string[] } | undefined;
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR ?? homedir();
    saved = JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')).mcpServers?.[NAME];
  } catch {} // Claude Code has no settings yet
  const s = server();
  const state = !saved ? 'off' : saved.command === s.command && saved.args?.join('\0') === s.args.join('\0') ? 'on' : 'other';
  // Opened from the download itself, this path disappears later.
  const temporary = /^\/Volumes\/|\/AppTranslocation\//.test(process.execPath);
  const problem = temporary ? 'Move Sessionkeep to your Applications folder and open it from there first.'
    : findClaude() ? undefined : 'Claude Code was not found on this Mac. If you have it, run the command below in a terminal.';
  return { state, command, problem };
}

export async function connectClaude(on: boolean): Promise<ClaudeLink> {
  const link = claudeLink();
  if (link.problem) throw new Error(link.problem);
  const claude = findClaude()!;
  const options = { timeout: 30_000, cwd: homedir() };
  try {
    if (link.state !== 'off') await run(claude, ['mcp', 'remove', NAME, '--scope', 'user'], options);
    if (on) await run(claude, addArgs(), options);
  } catch (e) {
    const said = (e as { stderr?: string }).stderr?.trim();
    throw new Error(`Claude Code could not change its settings${said ? `: ${said.split('\n')[0]}` : ''}`);
  }
  const now = claudeLink();
  if ((now.state === 'on') !== on) throw new Error('Claude Code did not save the change. Try the command below in a terminal');
  return now;
}
