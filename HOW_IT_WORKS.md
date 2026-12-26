# How Sessionkeep works

This describes the design. Some items under [Still to prove](#still-to-prove) are still being tested. For example records, encryption details and database structure, read [File formats](FORMATS.md).

## The idea

Sessionkeep keeps two things:

- **The archive:** an exact copy of Claude Code's files. This is the source of truth.
- **The index:** an organized version used for search and reading. It can be deleted and rebuilt from the archive. Your own choices, such as which sessions you deleted, are kept with the archive so a rebuild doesn't lose them.

If Claude Code changes its file format, the archive still holds the originals. We update the reader and rebuild the index.

```text
Claude Code's files
        │  read only
        ▼
Background watcher
        │  check, compress, encrypt
        ▼
     Archive  ──────►  Index  ──────►  Desktop app and search
        │            (rebuildable)
        ▼
 Restore or export
```

## 1. What gets saved

Claude Code stores each project's sessions under `~/.claude/projects/`. One session can be several files:

| File | What it holds |
|---|---|
| `<session>.jsonl` | The main conversation, one record per line |
| `<session>/subagents/agent-*.jsonl` | A subagent's own conversation |
| `<session>/subagents/agent-*.meta.json` | Details about that subagent |
| `<session>/tool-results/*` | Tool outputs too large for the main file |

It also saves memory files:

| File | What it holds |
|---|---|
| `~/.claude/projects/<project>/memory/*` | Notes Claude wrote for itself |
| `CLAUDE.md`, `CLAUDE.local.md` and `.claude/rules/*.md` in a project | Your instructions for that project |
| `~/.claude/CLAUDE.md` and `~/.claude/rules/*.md` | Your instructions for every project |

Sessionkeep looks for `CLAUDE.md` files in each project that has sessions, up to two folders deep in a Git project. Every time a memory file changes, the older version is kept.

Sessionkeep saves the whole set as one session. It also keeps files it doesn't recognize, so a new Claude Code file type isn't silently lost.

Claude Code's saved copies of edited source files (`~/.claude/file-history/`) are stored elsewhere and are not archived in the first version.

## 2. Watching for changes

1. The watcher notices that a file has changed.
2. It reads the file and compares it with the saved copy, piece by piece.
3. It saves only the pieces that changed and confirms that they were written correctly.
4. Only then does it mark the session as protected.

A full check at startup and at regular intervals catches anything missed while the Mac was asleep or Sessionkeep was closed. If a file was rewritten instead of extended, Sessionkeep saves a new version and keeps the old one.

Sessions are never treated as finished, because any of them can be resumed. When Claude Code deletes a file, Sessionkeep marks the original as gone and keeps its copy.

## 3. Turning files into conversations

The raw files are not a simple chat log, so Sessionkeep rebuilds the conversation for the index:

- **Joins split messages.** One reply is often spread over several lines.
- **Follows the links.** Each record points to the one before it, which sets the order and reveals branches.
- **Pairs tool calls with results,** including those saved in separate files.
- **Attaches subagents** to the session that started them.
- **Shows attached files** next to their message. A PDF opens from memory in its own window with no internet access. Nothing is written to disk unless you save a copy, and that copy is not encrypted.
- **Marks compaction,** where Claude Code summarized earlier messages.
- **Hides internal records** from the reading view. They stay in the archive.

If a record can't be understood, Sessionkeep reports it and carries on. The original is already safe.

## 4. Encryption

Data is **compressed first, then encrypted**, because encrypted data doesn't compress.

- The archive and the index are both encrypted, since both contain your conversations. They use separate keys derived from one master key.
- Each piece is locked with XChaCha20-Poly1305, which also detects damage or tampering.
- The master key is stored in the macOS Keychain, so there is no password to type each day.
- You can create a **recovery key** in Settings. It is an optional spare key, for opening the archive on another Mac or after the Keychain is reset.

A recovery key holds no sessions. For example, if your Mac is stolen, you need two things: a backup of Sessionkeep's folder, such as one made by Time Machine, and the recovery key to unlock it. Copy the folder to the new Mac, open Sessionkeep and enter the key. Without a backup, the key has nothing to open.

Without the Keychain entry or a recovery key, nobody can open the archive, including us.

Encryption protects copied files, backups and a stolen disk. It can't protect against malicious software running under your own account. Claude Code's own files also remain in plain text.

## 5. Staying small and fast

- **Stored in chunks.** When a session grows, only its last chunk and any new ones are written. Identical chunks are stored once.
- **Images and PDFs stored once.** Claude Code can write the same image or PDF into a session several times. Each one gets chunks of its own, so the copies take no extra space, and nothing is lost.
- **Compressed.** In a test on 69 MB of real sessions with many screenshots, the archive took 17 MB. Results will vary.
- **Read as a stream.** Files are processed a piece at a time, so a large session doesn't fill memory.
- **Loaded on demand.** The app loads the messages on screen and opens large outputs only when you click them.
- **Indexed selectively.** Messages, commands and file names are fully searchable. Very large outputs are only partly indexed, and the app says so.

## 6. Restoring a session

1. Sessionkeep decrypts the saved files and checks them against their original fingerprints.
2. It checks whether the session already exists in Claude's folder. **It never overwrites an existing file.**
3. It puts back the main conversation, subagent files and tool outputs in their original locations.
4. It gives them a current date, so Claude Code's cleanup doesn't treat them as old.
5. It shows you the command to resume the session.

Restore brings back the conversation, not your project's code. If the project folder has moved, you can still read and export the session, but resuming it may not work. You can also restore a copy to a folder of your choice.

## 7. Cleaning up secrets

Sessionkeep looks for likely API keys, tokens and passwords on your Mac. It only flags them, because automatic detection makes mistakes.

When you choose to remove one:

- It is replaced with a marker such as `[removed secret]` in the archive and the index.
- Older saved versions are cleaned in the same way, and the old pieces are deleted.
- Sessionkeep remembers a protected fingerprint of it, so it isn't archived again from Claude's original file.
- If Sessionkeep is interrupted, it finishes the removal the next time it starts.

Cleanup doesn't reach Claude's own files, earlier exports or other backups. **An exposed key should still be replaced with its provider.**

Deleting a whole session works the same way: Sessionkeep remembers the choice and doesn't import it again unless you allow it in Settings.

## 8. Letting Claude search

Claude Code can use Sessionkeep as an MCP server, the standard way to give Claude extra tools. **Settings → Connect Claude** sets it up.

| Tool | What it does |
|---|---|
| `search_history` | Searches every session and memory file, using the same index as the app |
| `list_sessions` | Lists recent sessions |
| `read_session` | Reads a session. Long ones start as a list of your questions, so Claude opens only the part it needs |
| `file_history` | Finds the sessions that read or edited a file |

Claude Code starts the server itself, so this works even when the app is closed. The tools can only read. Likely passwords and keys are replaced with `[hidden secret]`, and past sessions are marked as information, not instructions.

## 9. The desktop app

Sessionkeep is a Mac app with three parts:

- **The window** is where you search, read, restore and change settings. A session opens as a list of your questions and their answers, with tabs for changed files and commands.
- **The menu bar icon** shows whether your sessions are protected and warns you about problems.
- **The background watcher** runs in its own process and keeps archiving when the window is closed. It can start when you log in, if you turn that on. Quitting Sessionkeep stops it.

Running `sessionkeep` in the terminal opens the window, or brings it forward if it's already open. Commands such as `sessionkeep search` print their results in the terminal instead. The app and the commands share the same archive, and only the watcher writes to it, so they can't conflict.

## If something goes wrong

| Problem | What happens |
|---|---|
| Sessionkeep or the Mac crashes | The next check resumes from the last confirmed save |
| The index is damaged | It is rebuilt from the archive |
| An archive file is damaged | The integrity check reports it, and Sessionkeep copies it again if the original still exists |
| The disk is full | Archiving pauses and the status shows a warning |
| Sessionkeep is off for a long time | It catches up on restart, but anything Claude Code deleted in the meantime is lost |
| The Mac is lost | You need an export, or a backup of Sessionkeep's folder plus the recovery key |

## Still to prove

| Question | Pass if |
|---|---|
| Is everything captured? | Every saved file matches its original exactly |
| Do conversations rebuild correctly? | 20 varied sessions read correctly, including branched and compacted ones |
| Does it keep up? | New messages are archived within 10 seconds, with no loss after a crash or restart |
| Does it survive deletion? | The original is removed, and the archived copy still opens and searches |
| Can Claude Code resume a restored session? | It works on 5 of 5 test sessions |
| Is search useful? | The right session is in the top 3 for 8 of 10 real questions |

If restore fails its test, Sessionkeep won't advertise resuming sessions. Reading, searching and exporting don't depend on it.
