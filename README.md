<img src="build/logo.png" width="96" alt="Sessionkeep logo: a castle with a keyhole">

# Sessionkeep

**Claude Code deletes your sessions after 30 days by default. Sessionkeep keeps them, finds them and brings them back.**

Sessionkeep is a free, private archive for your Claude Code history. It runs on your Mac, needs no account and uploads nothing.

> **Status: early test version.** The Mac app and terminal commands work. To run it from source, read the [build plan](PROTOTYPE_PLAN.md).

## What it does

- **Keeps every session.** Conversations, subagent work and large tool outputs are archived automatically.
- **Keeps memory too.** Claude's own notes and your `CLAUDE.md` files are saved, along with older versions when they change.
- **Shows that you're protected.** You can see how many sessions are safe, when they were last checked and whether anything failed.
- **Finds the fix.** Search by words, project, date or file, then jump to the exact message.
- **Shows what happened, not just the chat.** Each session is a list of your questions with their answers. The work in between is folded into one line. Separate tabs show every file Claude changed and every command it ran, including the ones that failed.
- **Shows your images.** Screenshots appear next to the message they belong to. Each is stored once, so the archive stays small.
- **Keeps your attachments.** PDFs, text files and files mentioned with @ appear next to their message. Open them in the app or save a copy.
- **Looks how you like.** Choose from six colour themes, in light or dark.
- **Brings sessions back.** Restore a deleted session so Claude Code can resume it. *Files come back exactly, but we still have to prove that Claude Code resumes them.*
- **Lets Claude look things up.** Connect Claude Code in Settings, then ask "how did we fix the login timeout last month?" Claude searches your past sessions itself.
- **Cleans up secrets.** Sessionkeep finds likely API keys and passwords, and you choose what to remove.
- **Deletes for good.** A session you delete is removed from the archive and isn't saved again.
- **Lets you leave.** Export everything at any time in the original format.

## Install

For Macs with Apple silicon.

1. Open the downloaded `.dmg` file and drag Sessionkeep to Applications.
2. Open it. macOS says it can't check the app, because this test version isn't signed with an Apple developer account yet.
3. Go to **System Settings → Privacy & Security**, scroll down and choose **Open Anyway**. You only do this once.

## How you'll use it

Sessionkeep is a Mac desktop app with a small command-line tool. Open it like any other app or from the terminal:

| Command | What it does |
|---|---|
| `sessionkeep` | Opens the desktop app |
| `sessionkeep status` | Shows what is protected and any problems |
| `sessionkeep search "transaction timeout"` | Searches from the terminal |
| `sessionkeep restore <session>` | Puts a deleted session back |
| `sessionkeep export` | Saves a copy of your archive |

The first run finds your existing sessions and imports them with one click. After that, Sessionkeep archives new messages in the background as you work, even when its window is closed. A menu bar icon shows whether you're protected.

Sessionkeep can't recover sessions that Claude Code deleted before you installed it.

## Privacy

- Your archive and search index are encrypted on your Mac.
- The app works offline. Once a day it asks GitHub for the latest version number and sends nothing about you.
- If you connect Claude, it can only search and read. What it reads becomes part of that conversation and goes to Anthropic, like the rest of it. Likely passwords and keys are hidden first.
- Sessionkeep reads Claude Code's files, and the `CLAUDE.md` files in your projects, without changing them. It writes to Claude's folder only when you ask it to restore a session.

[How Sessionkeep works](HOW_IT_WORKS.md) explains the design, and [File formats](FORMATS.md) shows exactly what is stored.

## Price

Sessionkeep is free, including restore, export and secret cleanup. If it saves you some time, you can [support it with a donation](https://github.com/sponsors/Faraaz22?frequency=one-time).

## First version

**Included:** Claude Code on macOS.

**Not included:** cloud sync, team features, AI summaries, other coding assistants, Windows and Linux.

---

Sessionkeep is an independent project and is not affiliated with Anthropic.
