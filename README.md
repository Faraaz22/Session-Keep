<p align="center"><img src="build/logo.png" width="96" alt="Sessionkeep logo: a castle with a keyhole"></p>
<h1 align="center">Sessionkeep</h1>
<p align="center"><b>Keep every Claude Code session.</b><br>A free, private Mac app that saves your Claude Code history, so you can search it, share it and bring it back.</p>
<p align="center">
  <a href="https://github.com/Faraaz22/Session-Keep/releases/latest/download/Sessionkeep.dmg"><b>Install for Mac (M1 or newer)</b></a> &nbsp;·&nbsp;
  <a href="https://github.com/Faraaz22/Session-Keep/releases/latest/download/Sessionkeep-Intel.dmg"><b>Install for Intel Macs</b></a> &nbsp;·&nbsp;
  <a href="https://faraaz22.github.io/Session-Keep/">Website</a> &nbsp;·&nbsp;
  <a href="https://github.com/sponsors/Faraaz22?frequency=one-time">Donate</a>
</p>

![Searching for "login" in Sessionkeep finds matching sessions in different projects](docs/find.png)

Claude Code deletes your sessions after 30 days by default. Sessionkeep saves them automatically in an encrypted archive on your Mac, even while its window is closed.

**New in 0.5.0:** [share a session](#share-a-session) as one web page that opens in any browser.

## Why I made it

At work I had a lot of Claude Code tabs running at once, and it was hard to keep track of them. I kept going from tab to tab just to see what each one had changed. And when I went back to an old session, Claude Code had already deleted it.

So I built one place for all of it, as a solo developer. I can open any session, even a deleted one, and see what I asked, which files Claude changed and which commands it ran.

It also lets sessions build on each other. Through MCP, a new session can look up an older one, so I don't have to explain the same thing twice.

## What it does

### Share a session

Save a chat as one web page and send it to anyone. It opens in any browser, so they don't need Sessionkeep. It has your questions and Claude's replies, without the steps in between or your attachments. Likely passwords and keys are hidden, but unusual ones can be missed, so read it through before you send it.

![A session in Sessionkeep, and the same chat as a web page](docs/share-card.png)

### Find any old session

Search every project by words or file name, and jump to the exact message. Each session is laid out as your questions and Claude's answers, with the work in between folded away.

### Ask Claude about old work (MCP)

Sessionkeep has a built-in MCP server, so Claude Code can search your past sessions itself. Turn it on in Settings, then ask:

> How did we fix the login timeout last month?

| Claude can | MCP tool |
|---|---|
| Search your past sessions | `search_history` |
| List sessions | `list_sessions` |
| Read a session | `read_session` |
| Find the sessions that read or edited a file | `file_history` |

These tools can only read. Likely passwords and keys are hidden before Claude sees them, though unusual ones can be missed.

### Bring back deleted sessions

If Claude Code has deleted a session, Sessionkeep can put its files back where they were. It never replaces a file that's already there.

![A deleted session with a button to restore it to Claude Code](docs/restore.png)

### See what Claude changed

Every edited file and every command, in lists, including the commands that failed. Files changed by terminal commands or subagents are listed too.

![A changed file with removed lines in red and added lines in green](docs/changes.png)

### Keep images, PDFs and memory

Screenshots and attachments stay next to the message they belong to. Claude's memory and your `CLAUDE.md` files are saved too, with their older versions.

![A question with an attached PDF](docs/files.png)

### Clean up secrets

Sessionkeep finds API keys and passwords that may have ended up in your sessions, and you choose which to remove.

![A likely secret found in a session, with its value hidden](docs/secrets.png)

### And also

- **Export** everything at any time, in Claude Code's original format.
- **Delete** a session from the archive for good.
- **Choose your projects:** show all of them in the sidebar, or only the ones you pick.
- **Six colour themes**, in light and dark.

## Install

You need macOS 13 or later.

1. Download the version for your Mac: [M1 or newer](https://github.com/Faraaz22/Session-Keep/releases/latest/download/Sessionkeep.dmg) or [Intel](https://github.com/Faraaz22/Session-Keep/releases/latest/download/Sessionkeep-Intel.dmg). Not sure? **Apple menu → About This Mac** shows your chip.
2. Open the file and drag Sessionkeep to Applications.
3. Open Sessionkeep. macOS will say it can't check the app, because it isn't signed with Apple yet. Click **Done**, go to **System Settings → Privacy & Security**, scroll down to **Security** and choose **Open Anyway**.

   Or simply paste this in Terminal. It tells macOS that you trust this one app, then opens it:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Sessionkeep.app && open /Applications/Sessionkeep.app
   ```
4. Click **Start protecting sessions** to save the ones you already have. New messages are then saved automatically while Sessionkeep is running, even with its window closed.
5. Turn on **Settings → Protection → Open at login**, so it's running again after you restart your Mac. It's off by default, and nothing is saved while Sessionkeep is closed.

Sessionkeep can't recover sessions that were deleted before you installed it.

## Privacy

- Your archive and its search index are encrypted, and the key is kept in your Mac's Keychain.
- To open a backup of your archive on another Mac, you need a recovery key. Create one in **Settings → Archive** and keep it somewhere else. If you lose both the Keychain entry and the recovery key, nobody can open the archive.
- There is no account and no tracking, and your history is never uploaded.
- Once a day, the app asks GitHub for the latest version number. It sends nothing about you.
- Connecting Claude is optional. What Claude reads goes to Anthropic, like the rest of your conversation.

## Price

Sessionkeep is free. If it saves you some time, you can [support it with a donation](https://github.com/sponsors/Faraaz22?frequency=one-time).

## Licence

[MIT](LICENSE)
