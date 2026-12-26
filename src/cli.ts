#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Archive, kindOf, mainFile, sessionKey, type Manifest } from './archive.ts';
import { isOriginalDeleted } from './capture.ts';
import { errorText } from './files.ts';
import { checkSession, readSession, type Conversation } from './parse.ts';
import { serve } from './mcp.ts';
import { refuseRealClaude, restore } from './restore.ts';
import { SearchIndex } from './search-index.ts';
import { adoptOldArchive, archiveHome, claudeHome, createVault, recoverVault, replaceRecoveryKey, unlockVault } from './vault.ts';
import { runOnce, watch, type Health } from './watch.ts';

const HELP = `Sessionkeep

  (no command)                  open the desktop app
  init                          create the archive and show your recovery key
  scan                          archive everything once
  watch                         keep archiving until stopped
  status                        what is protected, and any problems
  sessions                      list sessions
  show <session> [--agent <id>] read a session (add --full for complete outputs)
  search <words> [--project <name>] [--since <YYYY-MM-DD>] [--limit <n>]
  verify                        check every archived file
  check                         check that conversations were rebuilt completely
  restore <session> [--to <dir>] give a session back to Claude Code
  delete <session> --yes        remove a session from the archive for good
  secrets                       list likely passwords and keys (values hidden)
  remove-secret <id> --yes      remove one from every saved session
  export --to <dir>             save readable copies of everything
  mcp                           let Claude search the archive (started by Claude Code)
  rebuild-index                 recreate the search index
  recover                       repair the Keychain entry with your recovery key`;

process.umask(0o077);
process.stdout.on('error', (e: NodeJS.ErrnoException) => process.exit(e.code === 'EPIPE' ? 0 : 1));

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    to: { type: 'string' }, project: { type: 'string' }, since: { type: 'string' }, limit: { type: 'string' },
    agent: { type: 'string' }, full: { type: 'boolean' }, yes: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  },
});
const [command = 'open', ...rest] = positionals;
if (command === 'scan' || command === 'watch') adoptOldArchive();
const home = archiveHome();

/** Saved text could contain terminal control codes, so remove them before printing. */
const safe = (s: string) => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const say = (s = '') => console.log(safe(s));
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
const day = (iso: string | null | undefined) => iso?.slice(0, 10) ?? 'no date';
const need = (v: string | undefined, what: string) => {
  if (!v) throw new Error(`missing ${what}. Run "help" to see the commands`);
  return v;
};
const problems = (list: string[], max = 10) => {
  for (const p of list.slice(0, max)) say(`  ! ${p}`);
  if (list.length > max) say(`  ! and ${list.length - max} more`);
};

function withIndex<T>(fn: (index: SearchIndex) => T): T {
  const keys = unlockVault(home);
  if (!SearchIndex.exists(home)) throw new Error('nothing is indexed yet. Run "scan" first');
  const index = new SearchIndex(home, keys.index);
  try {
    return fn(index);
  } finally {
    index.close();
  }
}

function withWriter<T>(fn: (archive: Archive, index: SearchIndex) => T): T {
  const keys = unlockVault(home);
  const archive = new Archive(home, keys, 'write');
  try {
    const index = new SearchIndex(home, keys.index);
    try {
      return fn(archive, index);
    } finally {
      index.close();
    }
  } finally {
    archive.close();
  }
}

const protectedCount = (a: Archive) => {
  const all = [...a.sessions.values()];
  const memory = all.filter((m) => kindOf(m) !== 'session').reduce((n, m) => n + m.files.length, 0);
  return `${plural(all.filter((m) => kindOf(m) === 'session').length, 'session')}${memory ? ` and ${plural(memory, 'memory file')}` : ''} protected`;
};
const reader = () => new Archive(home, unlockVault(home));

function print(c: Conversation) {
  c.messages.forEach((m, i) => {
    say(`\n── ${i + 1} · ${m.role}${m.alternate ? ' · other branch' : ''} · ${m.time ?? ''}`);
    for (const b of m.blocks) {
      if (b.kind === 'tool_call') say(`[${b.tool}]`);
      if (b.kind === 'tool_result') say(`[result${b.tool ? ` of ${b.tool}` : ''}${b.isError ? ', failed' : ''}${b.outputFile ? `, full output in ${b.outputFile}` : ''}]`);
      if (b.kind === 'thinking') say('[thinking]');
      const long = b.kind !== 'text' && !values.full && b.text.length > 600;
      say(long ? `${b.text.slice(0, 600)}\n… ${b.text.length - 600} more characters (use --full)` : b.text);
    }
  });
}

async function main(): Promise<number> {
  switch (values.help ? 'help' : command) {
    case 'open': {
      if (spawnSync('/usr/bin/open', ['-b', 'app.sessionkeep.desktop'], { stdio: 'ignore' }).status === 0) return 0;
      throw new Error('the desktop app is not installed. Run "help" to see the terminal commands');
    }

    case 'help':
      console.log(HELP);
      return 0;

    case 'mcp':
      await serve();
      return 0;

    case 'init': {
      createVault(home);
      const key = replaceRecoveryKey(home);
      say(`Archive created in ${home}\n\nYour recovery key:\n\n  ${key}\n`);
      say('Save it somewhere safe, away from this Mac. It is shown only once.');
      say('If you lose both this key and your Keychain, nobody can open the archive.');
      return 0;
    }

    case 'recover': {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      const key = await rl.question('Recovery key: ');
      rl.close();
      recoverVault(home, key);
      say('The key is back in place.');
      return 0;
    }

    case 'scan':
      return withWriter((archive, index) => {
        const r = runOnce(archive, index, claudeHome());
        while (archive.repackOne());
        say(`${plural(r.changed.length, 'item')} updated, ${protectedCount(archive)}.`);
        problems([...archive.unreadable, ...r.failures]);
        return r.failures.length || archive.unreadable.length ? 1 : 0;
      });

    case 'watch': {
      const keys = unlockVault(home);
      const archive = new Archive(home, keys, 'write');
      let index: SearchIndex;
      try {
        index = new SearchIndex(home, keys.index);
      } catch (e) {
        archive.close();
        throw e;
      }
      say(`Watching ${claudeHome()}. Press Ctrl+C to stop.`);
      problems(archive.unreadable);
      let last = '';
      const stop = watch(archive, index, claudeHome(), (r) => {
        const text = r.failures.join('\n');
        if (r.changed.length) say(`${new Date().toLocaleTimeString()}  ${plural(r.changed.length, 'item')} updated, ${protectedCount(archive)}`);
        if (text !== last) problems(r.failures);
        if (!text && last) say('Problems resolved.');
        last = text;
      });
      await new Promise<void>((done) => {
        process.once('SIGINT', done);
        process.once('SIGTERM', done);
      });
      stop();
      index.close();
      archive.close();
      return 0;
    }

    case 'status': {
      const archive = reader();
      const all = [...archive.sessions.values()];
      const files = all.flatMap((m) => m.files);
      say(`${protectedCount(archive)} (${plural(files.length, 'file')}, ${mb(files.reduce((n, f) => n + f.size, 0))} of originals, kept in ${mb(archive.storedBytes())})`);
      say(`${plural(all.filter((m) => kindOf(m) === 'session' && isOriginalDeleted(m)).length, 'session')} no longer in Claude's folder`);
      const older = files.reduce((n, f) => n + f.previous.length, 0);
      if (older) say(`${plural(older, 'older version')} kept of files that were rewritten`);
      const health = SearchIndex.exists(home) ? withIndex((i) => i.getMeta<Health>('health')) : undefined;
      say(health ? `Last checked ${new Date(health.checkedAt).toLocaleString()}` : 'Never checked. Run "scan"');
      const bad = [...archive.unreadable, ...(health?.failures ?? [])];
      say(bad.length ? `${plural(bad.length, 'problem')}:` : 'No problems found in the last check');
      problems(bad);
      if (health?.notArchived.length) {
        say('Not part of a session, so not archived:');
        for (const p of health.notArchived.slice(0, 10)) say(`  - ${p}`);
        if (health.notArchived.length > 10) say(`  - and ${health.notArchived.length - 10} more`);
      }
      return bad.length ? 1 : 0;
    }

    case 'sessions':
      for (const s of withIndex((i) => i.list()))
        say(`${s.sessionId.slice(0, 8).padEnd(8)}  ${day(s.end)}  ${s.project}  ${oneLine(s.title)}  (${plural(s.messages, s.kind === 'session' ? 'message' : 'file')}${s.originalDeleted ? ', original deleted' : ''})`);
      return 0;

    case 'show': {
      const archive = reader();
      const m = archive.find(need(rest[0], 'session'));
      const { main, subagents } = readSession(archive, m);
      if (values.agent) {
        const hits = subagents.filter((s) => s.conversation.path.includes(values.agent!));
        if (hits.length !== 1) throw new Error(`"${values.agent}" matches ${plural(hits.length, 'subagent')}`);
        print(hits[0]!.conversation);
        return 0;
      }
      if (!main) throw new Error('this session has no main conversation file');
      say(`${main.title ?? 'Untitled session'}\n${main.cwd ?? ''}${main.branch ? ` (${main.branch})` : ''}`);
      print(main);
      if (subagents.length) say('\nSubagents:');
      for (const s of subagents) say(`  ${s.conversation.path.split('/').at(-1)!.replace('.jsonl', '')}  ${s.info.description ?? ''}`);
      return 0;
    }

    case 'search': {
      const limit = values.limit ? Number(values.limit) : 10;
      if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a whole number above 0');
      if (values.since && Number.isNaN(Date.parse(values.since))) throw new Error('--since must be a date such as 2026-12-01');
      const hits = withIndex((i) => i.search(need(rest.join(' '), 'words to search for'), {
        limit, ...(values.project ? { project: values.project } : {}), ...(values.since ? { since: new Date(values.since).toISOString() } : {}),
      }));
      if (!hits.length) say('No matches.');
      for (const h of hits) {
        const where = h.message ? `${h.agent ? `${h.agent}, ` : ''}${h.kind === 'session' ? 'message' : 'file'} ${h.message}` : 'title or file name';
        say(`${h.sessionId.slice(0, 8).padEnd(8)}  ${day(h.end)}  ${h.project}  ${oneLine(h.title)}${h.originalDeleted ? '  (original deleted)' : ''}`);
        say(`          ${where}: ${oneLine(h.excerpt)}\n`);
      }
      return 0;
    }

    case 'verify': {
      let r = reader().verify();
      // A running watcher may replace a file mid-check, so only report what fails twice.
      if (r.problems.length) r = reader().verify();
      say(`${plural(r.files, 'file')} checked (${mb(r.bytes)}), ${plural(r.problems.length, 'problem')}`);
      problems(r.problems);
      return r.problems.length ? 1 : 0;
    }

    case 'check': {
      const archive = reader();
      let failed = 0;
      for (const m of archive.sessions.values()) {
        if (kindOf(m) !== 'session') continue;
        if (!mainFile(m)) {
          say(`note  ${m.sessionId.slice(0, 8)}  no main conversation file`);
          continue;
        }
        const r = checkSession(archive, m);
        if (r.problems.length) failed++;
        say(`${r.problems.length ? 'FAIL' : 'pass'}  ${m.sessionId.slice(0, 8)}  ${plural(r.messages, 'message')}, ${plural(r.blocks, 'part')}${r.notes.length ? `; ${r.notes.join('; ')}` : ''}`);
        problems(r.problems);
      }
      return failed ? 1 : 0;
    }

    case 'restore': {
      const target = resolve(values.to ?? claudeHome());
      const archive = reader();
      const m = archive.find(need(rest[0], 'session'));
      const cwd = readSession(archive, m).main?.cwd;
      say(`Restored ${plural(restore(archive, m, target, { keepExisting: true }).length, 'file')}. To resume:`);
      const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
      say(`  ${cwd ? `cd ${quote(cwd)} && ` : ''}${values.to ? `CLAUDE_CONFIG_DIR=${quote(target)} ` : ''}claude --resume ${m.sessionId}`);
      return 0;
    }

    case 'export': {
      const target = resolve(need(values.to, '--to <folder>'));
      refuseRealClaude(target);
      const archive = reader();
      const failures = [...archive.unreadable];
      let files = 0;
      for (const m of archive.sessions.values() as Iterable<Manifest>) {
        try {
          files += restore(archive, m, target).length;
        } catch (e) {
          failures.push(`${m.sessionId}: ${errorText(e)}`);
        }
      }
      say(`Exported ${plural(files, 'file')} to ${target}. These copies are not encrypted.`);
      problems(failures);
      return failures.length ? 1 : 0;
    }

    case 'delete':
      return withWriter((archive, index) => {
        const m = archive.find(need(rest[0], 'session'));
        if (!values.yes) throw new Error(`this removes session ${m.sessionId} for good. Add --yes to go ahead`);
        archive.delete(sessionKey(m));
        index.sync(archive);
        index.compact();
        say("Deleted from the archive. Claude Code's own copy, if it still has one, was not touched.");
        return 0;
      });

    case 'secrets': {
      const found = reader().secrets();
      for (const s of found) say(`${s.id.slice(0, 8)}  ${s.kind}  ${s.preview}  (${plural(s.count, 'time')} in ${plural(s.sessions.length, 'session')})`);
      say(found.length ? '\nUse "remove-secret <id> --yes" to remove one.' : 'No likely secrets found.');
      return 0;
    }

    case 'remove-secret':
      return withWriter((archive, index) => {
        const id = need(rest[0], 'secret id');
        const hits = archive.secrets().filter((s) => s.id.startsWith(id));
        if (hits.length !== 1) throw new Error(`"${id}" matches ${plural(hits.length, 'secret')}`);
        if (!values.yes) throw new Error('this cannot be undone. Add --yes to go ahead');
        archive.removeSecrets([hits[0]!.value]);
        index.sync(archive);
        index.compact();
        say("Removed from the archive. Claude Code's own files still contain it, so replace it with its provider.");
        return 0;
      });

    case 'rebuild-index': {
      const keys = unlockVault(home);
      const archive = new Archive(home, keys, 'write');
      try {
        SearchIndex.remove(home);
        const index = new SearchIndex(home, keys.index);
        const failures = index.sync(archive);
        index.close();
        say(`Indexed ${plural(archive.sessions.size - failures.length, 'session')}.`);
        problems(failures);
        return failures.length ? 1 : 0;
      } finally {
        archive.close();
      }
    }

    default:
      throw new Error(`unknown command "${command}". Run "help" to see the commands`);
  }
}

main().then(
  (code) => (process.exitCode = code),
  (e) => {
    console.error(safe(`Sessionkeep: ${errorText(e)}`));
    process.exitCode = 1;
  },
);
