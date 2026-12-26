# Prototype build plan

A command-line test of Sessionkeep's core on macOS with Claude Code. It answers one question: **can Sessionkeep be trusted to keep, rebuild and return real sessions?** The desktop app uses the same core code.

## Rules

- Sessionkeep writes to Claude's folder only when you restore a session. It adds missing files and never replaces one.
- Everything stays on this Mac. Sessionkeep makes no network requests.
- Tests use made-up sessions or a temporary archive.
- Nothing is dropped silently. Unknown records and failures are reported.

## Steps

| # | Build | Done when |
|---|---|---|
| 1 | Keys, recovery key, encrypted files | Tampered, swapped or wrongly keyed files are rejected |
| 2 | Capture sessions, subagents and tool outputs | Every archived file matches its original |
| 3 | Background watcher | New messages are saved within 10 seconds and survive a forced stop |
| 4 | Conversation rebuilding | Every message appears exactly once, with tools, subagents and branches linked |
| 5 | Encrypted index and search | Search works after the original is deleted and after a rebuild |
| 6 | Restore and export | Files match exactly, and nothing is overwritten |
| 7 | Resume test with Claude Code | 5 of 5 restored sessions resume in a separate setup |
| 8 | Trial with 3–5 heavy users | They share pass/fail results only, never conversations |

## Running it

Needs Node 24 or later:

```sh
npm install
npm run app
```

`npm run package` builds the download, `release/Sessionkeep.dmg`. The terminal commands also work without the app, for example `npm run sessionkeep -- status`. Only one of the app and `watch` can archive at a time.

`npm test` builds the app and runs the automated tests, including the app itself. Set `SESSIONKEEP_HOME` and `SESSIONKEEP_KEY_FILE` to use a temporary archive and key instead of the real location and the Keychain.

## Commands

| Command | Purpose |
|---|---|
| (none) | Opens the installed desktop app |
| `init` | Creates the archive and a recovery key |
| `scan` / `watch` | Archives once / keeps archiving |
| `status` | Shows what is protected and any problems |
| `sessions`, `show`, `search` | Lists, reads and finds sessions |
| `verify` | Checks every archived file |
| `check` | Checks that conversations were rebuilt completely |
| `restore`, `export` | Returns one session / everything |
| `delete` | Removes a session for good |
| `secrets`, `remove-secret` | Finds and removes passwords and keys |
| `mcp` | Lets Claude search the archive. Claude Code starts it |
| `rebuild-index` | Recreates the index from the archive |
| `recover` | Repairs the Keychain entry using the recovery key |

## Tools

TypeScript on Node 24, `@noble/ciphers` for encryption, and SQLite with SQLCipher and FTS5. The app uses Electron, React and Tailwind CSS. Compression, hashing and tests use Node's built-in features.

## The desktop app

Built: one-click setup, session list, search, question view, changed files, commands, images, attached files, find in session, subagents, memory files with older versions, restore, delete, secret cleanup, export, archive check, optional recovery key, connecting Claude, Mac download, menu bar icon, colour themes and starting at login.

Still to build:

- Proof that Claude Code resumes a restored session (step 7).
- Saved items and renamed projects.
- Automatic repair of damaged archive files.
- Tighter Keychain access. The prototype uses macOS's `security` tool, so other programs running under your account could request the key.
- An Apple Developer ID signature and notarization, so other people can open the app without a warning.
- The public GitHub page for downloads, then `updateRepo`. Automatic updates need the Apple signature first.
- A version for Intel Macs.

## Releasing a version

1. Raise `version` in `package.json`, and add the new features at the top of [CHANGELOG.md](CHANGELOG.md). A test checks that the two match.
2. Run `npm test`, then `npm run package`.
3. On GitHub, create a release tagged `v<version>`. Paste the new changelog lines as its description and attach `release/Sessionkeep.dmg`. Keep that file name: the website's button uses it.

Installed copies notice within a day and show those lines. The app asks the public GitHub repository named in `updateRepo` in `package.json`, written as `owner/name`. While that is empty, it never asks.

## Publishing the website

1. Push the project to a public GitHub repository and publish a release (above). Until then the install button has nothing to download.
2. In the repository, open **Settings → Pages**, choose **Deploy from a branch**, then `main` and `/docs`.
3. The page works out its repository from its `github.io` address. With your own domain, fill in `repo` near the end of `docs/index.html`.

After the app is signed with an Apple Developer ID, remove the "Allow it once" step from the page.

## What the project files are for

| Folder or file | Purpose |
|---|---|
| `src/` | The core: capture, encryption, search, restore, secret cleanup and terminal commands |
| `app/` | The desktop app. `ui/` holds the screens |
| `test/` | Automated tests |
| `build/` | The build scripts and icons |
| `docs/` | The website, ready for GitHub Pages |
| `package.json`, `package-lock.json`, `tsconfig.json` | Project settings and exact library versions |
| `node_modules/`, `dist/`, `release/` | Created automatically. Safe to delete while Sessionkeep is closed, and never published |
