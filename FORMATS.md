# Sessionkeep file formats

What Claude Code's files look like, and how Sessionkeep stores them. For the overall design, read [How Sessionkeep works](HOW_IT_WORKS.md).

- **Part 1** comes from real sessions made by Claude Code 2.1.357 and 2.1.358. Examples are shortened and use made-up content. Anthropic says this format is internal and can change in any release.
- **Parts 2 to 4** are Sessionkeep's own formats.

## 1. Claude Code's files

```text
~/.claude/projects/
└── -Users-sam-code-my-app/            project path, with / replaced by -
    ├── 5991eaf1-….jsonl               main conversation
    └── 5991eaf1-…/
        ├── subagents/
        │   ├── agent-ae7e0e49.jsonl       subagent conversation
        │   └── agent-ae7e0e49.meta.json   subagent details
        └── tool-results/
            └── b5xu0kmh0.txt              large tool output
```

A `.jsonl` file has one JSON record per line. New records are normally added at the end.

### Your message

```json
{
  "type": "user",
  "uuid": "aaa-1",
  "parentUuid": null,
  "sessionId": "5991eaf1-…",
  "timestamp": "2026-12-24T10:15:00.000Z",
  "cwd": "/Users/sam/code/my-app",
  "gitBranch": "main",
  "version": "2.1.357",
  "isSidechain": false,
  "message": { "role": "user", "content": "Why does the login test fail?" }
}
```

`content` is either plain text or a list of blocks. `parentUuid` points to the previous record. The remaining examples leave out most of the shared fields.

### Claude's reply

One reply is usually split over several lines that share the same `message.id`:

```json
{"type":"assistant","uuid":"bbb-1","parentUuid":"aaa-1","message":{"id":"msg_01","role":"assistant","content":[{"type":"text","text":"I'll run the test."}]}}
{"type":"assistant","uuid":"bbb-2","parentUuid":"bbb-1","message":{"id":"msg_01","role":"assistant","content":[{"type":"tool_use","id":"toolu_01","name":"Bash","input":{"command":"npm test"}}]}}
```

There are also `thinking` blocks. Their text is often empty, and Sessionkeep can only show what was saved.

### Tool result

Results are stored as `user` records, even though you didn't write them. `tool_use_id` matches the tool call:

```json
{"type":"user","uuid":"ccc-1","parentUuid":"bbb-2","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_01","content":"1 test failed…","is_error":false}]},"toolUseResult":{"stdout":"1 test failed…","stderr":""}}
```

The output often appears twice, in `content` and in `toolUseResult`. The index keeps it once.

### Large tool output

The record holds a preview and the location of the full file:

```json
{"content":"<persisted-output>\nOutput too large (56.6KB). Full output saved to: …","toolUseResult":{"persistedOutputPath":"…/tool-results/b5xu0kmh0.txt","persistedOutputSize":57920}}
```

### Subagent

The `.jsonl` file looks like a normal conversation, with `"isSidechain": true` and an `agentId`. The `.meta.json` file links it to the tool call that started it:

```json
{ "agentType": "Explore", "description": "Find login code", "toolUseId": "toolu_02", "spawnDepth": 1 }
```

### Other records

| Type | Meaning | What Sessionkeep does |
|---|---|---|
| `system` / `compact_boundary` | Earlier messages were summarized. `logicalParentUuid` links back to them | Shows a divider and keeps the order |
| `ai-title` | A generated title | Uses the latest one |
| `attachment` | A file mentioned with @, or context added by Claude Code | Shows files; hides the rest |
| `file-history-snapshot`, `file-history-delta` | Points to backups of edited files | Archives it, hides it |
| `api-request`, `last-prompt`, `queue-operation` and similar | Internal bookkeeping | Archives it, hides it |
| Anything unknown | A new or changed format | Archives it and reports it |

## 2. Sessionkeep's folder

```text
~/Library/Application Support/Sessionkeep/
├── vault.json                 format version, and a locked key copy if you made a recovery key
├── archive/
│   ├── objects/7f/7f3a….rcl   encrypted pieces of files
│   ├── sessions/c41d….rcl     encrypted list of each session's files
│   └── library.rcl            encrypted user choices
├── index/index.db            encrypted, rebuildable
└── logs/                      never contains conversation text
```

**Everything needed for recovery is in `archive/` and `vault.json`,** plus the key: from this Mac's Keychain, or your recovery key.

### Session list

Each session has a manifest that says how to rebuild its files. Once unlocked, it looks like this:

```json
{
  "format": 1,
  "sessionId": "5991eaf1-…",
  "projectDir": "-Users-sam-code-my-app",
  "files": [
    {
      "path": "5991eaf1-….jsonl",
      "size": 2310442,
      "mtimeMs": 1782296100000,
      "sha256": "e3b0…",
      "chunks": ["7f3a…", "09bc…", "d812…"],
      "savedAt": "2026-12-24T10:15:01.000Z",
      "originalDeleted": false,
      "previous": []
    }
  ]
}
```

Memory files use the same structure, with `memory` or `instructions` in place of the session ID. Their `previous` list keeps every older version.

Joining the chunks in order gives the original file. The `sha256` fingerprint proves that it matches. `layout` says how the file was split. Files saved by versions before 0.3 have none, and are converted in the background. `previous` holds older copies if Claude Code rewrote the file. If secrets were removed, `source` also records the size and fingerprint of Claude's untouched file, so Sessionkeep can tell when it changes.

### Library

`library.rcl` holds what can't be rebuilt from Claude's files: sessions you deleted, keyed fingerprints of secrets you removed, and those you marked as not a secret. It never holds the secrets themselves.

## 3. Encryption

### Keys

```text
Master key (random, 256-bit, stored in the macOS Keychain)
   ├── archive key       locks chunks, manifests and the library
   ├── index key         locks the search database
   └── fingerprint key   names chunks and recognizes removed secrets

Recovery key (optional) ── unlocks a second copy of the master key, kept in vault.json
```

The three working keys are derived from the master key with HKDF-SHA-256. The recovery key itself is never stored by Sessionkeep.

### Saving a file

1. Split the file into chunks of up to 1 MB. Embedded images and files (base64 runs of 16 KB or more) get chunks of their own, so repeats are stored once.
2. Name each chunk using a keyed fingerprint (HMAC-SHA-256). The name reveals nothing about the content, and identical chunks get the same name.
3. Compress the chunk with Zstandard.
4. Encrypt it with XChaCha20-Poly1305, using a new random nonce each time.
5. Write the chunk, read it back to check it, then update the manifest.

The manifest is always updated last, so a crash can't leave it pointing to missing data. As a session grows, only its last, partly filled chunk is replaced.

### Inside an `.rcl` file

| Part | Size | Purpose |
|---|---|---|
| `RCL` + version | 4 bytes | Identifies the format. The letters come from the app's first working name |
| Nonce | 24 bytes | Makes each encryption unique |
| Encrypted data | Varies | The compressed content |
| Authentication tag | 16 bytes | Detects damage or tampering |

The object's name is also authenticated, so encrypted files can't be swapped without Sessionkeep noticing.

We'll use established encryption libraries and never write our own algorithms.

## 4. The index

One SQLite database, encrypted with SQLCipher. Search uses SQLite's built-in FTS5.

| Table | Main fields |
|---|---|
| `projects` | name, folder path |
| `sessions` | project, kind (session or memory), title, start and end, Git branch, protection status |
| `messages` | session, parent message, role, time, order, subagent |
| `blocks` | message, kind (text, code, tool call, tool result), text, location in the archive |
| `files_touched` | session, file path, read or edited |
| `search` | searchable text from titles, messages, commands and file paths |

Using the examples above, the index would hold:

| Role | Kind | Text |
|---|---|---|
| user | text | Why does the login test fail? |
| assistant | text | I'll run the test. |
| assistant | tool call | Bash: `npm test` |
| tool | tool result | 1 test failed… |

The two reply lines become one message with two blocks, and the tool result is no longer shown as something you wrote. For very large outputs, the index stores the beginning and end, plus the archive location of the full text.

Each block remembers where it came from, so search results can open the exact message and show the original record.
