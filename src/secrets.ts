import { createHmac } from 'node:crypto';
import type { Keys } from './crypto.ts';

/** What Sessionkeep remembers about a removed secret: enough to recognise it, not to read it. */
export type Mark = { id: string; length: number; weak: number };
export const MARKER = Buffer.from('[removed secret]');

const PATTERNS: [kind: string, pattern: RegExp][] = [
  ['Anthropic key', /(?<![\w-])sk-ant-[\w-]{20,200}/g],
  ['OpenAI key', /(?<![\w-])sk-(?!ant-)(?:proj-|svcacct-|admin-)?[\w-]{20,200}/g],
  ['GitHub token', /(?<!\w)(?:gh[pousr]_[A-Za-z0-9]{36,100}|github_pat_\w{40,120})/g],
  ['GitLab token', /(?<![\w-])glpat-[\w-]{20,60}/g],
  ['AWS access key', /(?<![A-Za-z0-9/+])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9/+])/g],
  ['Google API key', /(?<![\w-])AIza[\w-]{35}(?![\w-])/g],
  ['Slack token', /(?<![\w-])xox[abeoprs]-[A-Za-z0-9-]{20,200}/g],
  ['Stripe key', /(?<!\w)(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,200}|(?<!\w)whsec_[A-Za-z0-9]{24,100}/g],
  ['npm token', /(?<!\w)npm_[A-Za-z0-9]{36}(?!\w)/g],
  ['Private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[A-Za-z0-9+/=\s\\nr]{64,8000}-----END (?:[A-Z]+ )?PRIVATE KEY-----/g],
  ['Password in an address', /(?<=\b[a-z][a-z0-9+.-]{2,20}:\/\/[^\s:/@"'\\]{1,80}:)[^\s:/@"'\\<>${}]{6,120}(?=@[\w.-])/g],
  // The name must end in a word such as "password", then = or :, then a value.
  ['Password or token', /(?<=(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)(?:\\?["'])?\s{0,3}[=:]\s{0,3}(?:\\?["'])?)[A-Za-z0-9_\-./+=~!@#%^&*]{8,200}/gi],
];
const GENERIC = 'Password or token';

/** Skips obvious code and placeholders, which would bury the real ones. */
function looksReal(value: string): boolean {
  if (/^(process|import|config|env|this|self|req|res|options|props|os|settings)\b[.]/i.test(value)) return false;
  if (/example|placeholder|changeme|your[-_]|xxxx|\*{3}|\.{3}|^(test|dummy|fake|undefined|string|boolean|function)/i.test(value)) return false;
  if (/^[./~]|\/\//.test(value) || /^(.)\1+$/.test(value)) return false;
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value) && new Set(value).size >= 6;
}

export type Found = { kind: string; value: string };
const SIZE = 1024 * 1024;
const OVERLAP = 9000;

export function* findSecrets(parts: Iterable<Buffer>): Generator<Found> {
  let carry = '', seen = 0;
  const search = function* (text: string, from: number, upTo: number) {
    const taken: [number, number][] = [];
    for (const [kind, pattern] of PATTERNS)
      for (const m of text.matchAll(pattern)) {
        const at = m.index, end = at + m[0].length;
        if (at < from || at >= upTo || taken.some(([a, b]) => at < b && end > a)) continue;
        if (kind === GENERIC && !looksReal(m[0])) continue;
        taken.push([at, end]);
        yield { kind, value: m[0] };
      }
  };
  for (const part of parts)
    for (let i = 0; i < part.length; i += SIZE) {
      const text = carry + part.subarray(i, i + SIZE).toString('latin1');
      const upTo = Math.max(0, text.length - OVERLAP);
      yield* search(text, seen, upTo);
      // Keep a little before the cut too, so names such as "password=" are still in view.
      carry = text.slice(Math.max(0, upTo - 120));
      seen = Math.max(seen - (text.length - carry.length), Math.min(120, upTo));
    }
  yield* search(carry, seen, Infinity);
}

/** Finds likely secrets in some texts, and returns a function that hides those same values anywhere. */
export function secretHider(texts: Iterable<Iterable<Buffer>>): (s: string) => string {
  const found = new Set<string>();
  for (const parts of texts) for (const f of findSecrets(parts)) found.add(Buffer.from(f.value, 'latin1').toString('utf8'));
  const values = [...found].sort((a, b) => b.length - a.length);
  return (s) => values.reduce((t, value) => t.replaceAll(value, '[hidden secret]'), s);
}

export const preview = (kind: string, value: string) =>
  kind === 'Private key' ? `${value.length} characters`
  : kind === GENERIC || kind.startsWith('Password') ? `${value.slice(0, 2)}${'•'.repeat(6)}, ${value.length} characters`
  : `${value.slice(0, 7)}••••••${value.slice(-3)}`;

/** Recognises marked secrets anywhere in a file, whatever surrounds them. */
export class Cleaner {
  readonly #keys: Keys;
  readonly #table = new Int32Array(256);
  readonly #groups = new Map<number, Map<number, Set<string>>>();
  readonly #longest: number = 0;

  constructor(keys: Keys, marks: Mark[] = []) {
    this.#keys = keys;
    const seed = Buffer.concat([0, 1, 2, 3].map((i) => createHmac('sha512', keys.fingerprint).update(`weak ${i}`).digest()));
    for (let i = 0; i < 256; i++) this.#table[i] = Math.imul(seed.readInt32LE((i % 64) * 4) ^ (i * 0x9e3779b1), 0x85ebca6b) ^ i;
    for (const m of marks) {
      if (!this.#groups.has(m.length)) this.#groups.set(m.length, new Map());
      const group = this.#groups.get(m.length)!;
      group.set(m.weak, (group.get(m.weak) ?? new Set()).add(m.id));
      this.#longest = Math.max(this.#longest, m.length);
    }
  }
  get active() {
    return this.#groups.size > 0;
  }

  #id = (data: Buffer) => createHmac('sha256', this.#keys.fingerprint).update('secret\0').update(data).digest('hex');
  mark(value: string): Mark {
    const data = Buffer.from(value, 'latin1');
    let weak = 0;
    for (const c of data) weak = (Math.imul(weak, 31) + this.#table[c]!) | 0;
    return { id: this.#id(data), length: data.length, weak };
  }

  /** A fast rolling check finds candidates. A keyed fingerprint then confirms each one. */
  #hits(buf: Buffer): [number, number][] {
    const hits: [number, number][] = [];
    for (const [length, group] of this.#groups) {
      if (buf.length < length) continue;
      let out = 1;
      for (let i = 0; i < length; i++) out = Math.imul(out, 31);
      let h = 0;
      for (let i = 0; i < buf.length; i++) {
        h = (Math.imul(h, 31) + this.#table[buf[i]!]!) | 0;
        if (i >= length) h = (h - Math.imul(out, this.#table[buf[i - length]!]!)) | 0;
        if (i < length - 1) continue;
        const ids = group.get(h);
        if (ids?.has(this.#id(buf.subarray(i - length + 1, i + 1)))) hits.push([i - length + 1, length]);
      }
    }
    return hits.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  }

  *clean(parts: Iterable<Buffer>, found: () => void): Generator<Buffer> {
    let rest: Buffer = Buffer.alloc(0);
    const run = (buf: Buffer, last: boolean): [Buffer[], Buffer] => {
      // A secret starting before this point is completely inside the buffer.
      const limit = last ? buf.length : Math.max(0, buf.length - this.#longest + 1);
      const out: Buffer[] = [];
      let at = 0;
      for (const [start, length] of this.#hits(buf)) {
        if (start >= limit) break;
        if (start < at) continue;
        out.push(buf.subarray(at, start), MARKER);
        at = start + length;
        found();
      }
      const end = Math.max(at, limit);
      out.push(buf.subarray(at, end));
      return [out, buf.subarray(end)];
    };
    for (const part of parts) {
      const [out, left] = run(rest.length ? Buffer.concat([rest, part]) : part, false);
      rest = left;
      yield* out;
    }
    yield* run(rest, true)[0];
  }
}
