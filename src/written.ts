// Works out which files a terminal command wrote. Claude Code saves the command, but not what it changed.
import { posix } from 'node:path';

export type Written = { path: string; deleted?: true; /** What was written, when the command contains it. */ content?: string };

/** Stands for a part that is only known while the command runs, such as $(date). */
const UNKNOWN = '\0';
const SCRATCH = /^(\/private)?\/(tmp|var|dev)(\/|$)/;
const MAX = 200_000;

type Word = string[]; // every value it can have, when a loop gives it several
type Command = { words: Word[]; out: { to: Word; append: boolean }[]; heredoc?: string; cwd: string };
type Vars = Map<string, string[]>;

const join = (a: string[], b: string[]) => a.flatMap((x) => b.map((y) => (x.length + y.length > MAX ? UNKNOWN : x + y))).slice(0, 50);

function split(text: string, start: string): Command[] {
  const commands: Command[] = [], vars: Vars = new Map(), folders: string[] = [], waiting: { end: string; strip: boolean; of: Command }[] = [];
  let cwd = start, i = 0;
  const home = /^\/(Users|home)\/[^/]+/.exec(start)?.[0];
  if (home) vars.set('HOME', [home]);
  let now: Command = { words: [], out: [], cwd };
  let word: Word | undefined, redirect: { append: boolean } | undefined;

  const add = (values: string[]) => { word = join(word ?? [''], values); };
  const endWord = () => {
    if (!word) return;
    if (redirect) now.out.push({ to: word, append: redirect.append });
    else now.words.push(word);
    word = redirect = undefined;
  };
  const endCommand = () => {
    endWord();
    redirect = undefined;
    let { words } = now;
    while (words.length && /^(do|then|else|if|while|until|!|\{|sudo|command|nohup|time|exec|env|export|local|\w+=[\s\S]*)$/.test(words[0]![0]!)) {
      const set = /^(\w+)=/.exec(words[0]![0]!);
      if (set) vars.set(set[1]!, words[0]!.map((w) => w.slice(set[0].length).replace(/^~(?=\/|$)/, home ?? UNKNOWN)));
      words = words.slice(1);
    }
    if (words[0]?.[0] === 'for' && words[2]?.[0] === 'in') vars.set(words[1]![0]!, words.slice(3).flat().slice(0, 50));
    else if (words[0]?.[0] === 'cd' && words[1]) cwd = words[1][0]!.includes(UNKNOWN) ? UNKNOWN : posix.resolve(cwd, words[1][0]!);
    now.words = words;
    if (words.length || now.out.length) commands.push(now);
    now = { words: [], out: [], cwd };
  };
  const skipTo = (close: string, open: string) => {
    for (let depth = 1; i < text.length && depth; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === "'" && close === ')') { const e = text.indexOf("'", i + 1); if (e > 0) i = e; }
      else if (text[i] === close) depth--;
      else if (text[i] === open) depth++;
    }
  };
  const dollar = () => {
    const name = /^\$(?:(\w+)|\{(\w+)\})/.exec(text.slice(i, i + 80));
    if (name) { i += name[0].length; add(vars.get(name[1] ?? name[2]!) ?? [UNKNOWN]); }
    else if (text[i + 1] === '(') { i += 2; skipTo(')', '('); add([UNKNOWN]); }
    else if (text[i + 1] === '{') { i += 2; skipTo('}', '{'); add([UNKNOWN]); }
    else { i++; add(['$']); }
  };

  while (i < text.length) {
    const c = text[i]!;
    if (c === '\\') { if (text[i + 1] !== '\n') add([text[i + 1] ?? '']); i += 2; }
    else if (c === "'") { const e = text.indexOf("'", i + 1); add([text.slice(i + 1, e < 0 ? undefined : e)]); i = e < 0 ? text.length : e + 1; }
    else if (c === '"') {
      i++; add(['']);
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') { add([/["\\$`]/.test(text[i + 1] ?? '') ? text[i + 1]! : text[i + 1] === '\n' ? '' : text.slice(i, i + 2)]); i += 2; }
        else if (text[i] === '$') dollar();
        else if (text[i] === '`') { i++; skipTo('`', ''); add([UNKNOWN]); }
        else { const from = i; while (i < text.length && !/["\\$`]/.test(text[i]!)) i++; add([text.slice(from, i)]); }
      }
      i++;
    } else if (c === '$') dollar();
    else if (c === '`') { i++; skipTo('`', ''); add([UNKNOWN]); }
    else if (c === '~' && !word && /^([/\s;]|$)/.test(text[i + 1] ?? '')) { add([home ?? UNKNOWN]); i++; }
    else if (c === '#' && !word) { while (i < text.length && text[i] !== '\n') i++; }
    else if (c === '\n') {
      endCommand(); i++;
      for (const w of waiting.splice(0)) {
        const body: string[] = [];
        while (i < text.length) {
          const e = text.indexOf('\n', i), row = text.slice(i, e < 0 ? undefined : e);
          i = e < 0 ? text.length : e + 1;
          const plain = w.strip ? row.replace(/^\t+/, '') : row;
          if (plain === w.end) break;
          body.push(plain);
        }
        w.of.heredoc = body.join('\n');
      }
    } else if (text.startsWith('<<<', i)) { endWord(); i += 3; }
    else if (text.startsWith('<<', i)) {
      endWord();
      const m = /^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([\w.-]+))/.exec(text.slice(i, i + 200));
      if (m) { waiting.push({ end: m[2] ?? m[3] ?? m[4]!, strip: m[1] === '-', of: now }); i += m[0].length; } else i += 2;
    } else if (c === '>' || (c === '&' && text[i + 1] === '>')) {
      if (word && /^\d$/.test(word[0]!)) word = undefined;
      endWord();
      if (c === '&') i++;
      const append = text[i + 1] === '>';
      i += append ? 2 : 1;
      if (text[i] === '|') i++;
      if (text[i] === '&') { i++; while (/[\d-]/.test(text[i] ?? '')) i++; } // 2>&1
      else { while (text[i] === ' ') i++; redirect = { append }; }
    } else if (c === '<') { endWord(); i++; while (text[i] === ' ') i++; if (text[i] === '(') { i++; skipTo(')', '('); } else { while (i < text.length && !/[\s;|&]/.test(text[i]!)) i++; } }
    else if (c === '(') { endCommand(); folders.push(cwd); i++; }
    else if (c === ')') { endCommand(); cwd = folders.pop() ?? cwd; now.cwd = cwd; i++; }
    else if (/[;|&]/.test(c)) { endCommand(); i++; }
    else if (/\s/.test(c)) { endWord(); i++; }
    else { const from = i; while (i < text.length && !/[\s;|&<>()'"\\$`]/.test(text[i]!)) i++; add([text.slice(from, i)]); }
  }
  endCommand();
  return commands;
}

const TEXT = String.raw`(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")`;
const literals = (code: string) => [...code.matchAll(new RegExp(TEXT, 'g'))].map((m) => m[1] ?? m[2]!);

/** Files that a Python or JavaScript script writes. */
function fromScript(source: string, args: string[], cwd: string): string[] {
  // Long strings are usually the new content, and can hold code of their own.
  const code = source.replace(/('''|""")[\s\S]*?\1/g, "''").replace(/`[^`]*`/g, "''");
  const found: string[] = [];
  let unclear = false;
  const valuesOf = (expression: string, depth = 0): string[] => {
    const joined = /^(?:os\.)?(?:path\.)?(?:join|resolve)\(([^()]*)\)$/.exec(expression.trim());
    if (joined && depth < 4) return joined[1]!.split(',').map((p) => valuesOf(p, depth + 1)).reduce((a, b) => join(a.map((x) => x.replace(/\/?$/, '/')), b));
    const e = expression.trim().replace(/^(?:os\.path\.)?(?:expanduser|abspath|realpath)\(\s*([\s\S]*?)\s*\)$/, '$1').replace(/^(?:pathlib\.)?Path\(\s*([\s\S]*?)\s*\)$/, '$1').trim();
    const given = /^(?:sys|process)\.argv\[(\d)\]$/.exec(e);
    if (given) return args[Number(given[1])] === undefined ? [] : [args[Number(given[1])]!];
    const only = new RegExp(`^[rub]?${TEXT}$`).exec(e);
    if (only) return [only[1] ?? only[2]!];
    const sum = /^([\s\S]+?)\s*[+/]\s*([^+/]+)$/.exec(e);
    if (sum && depth < 4) return join(valuesOf(sum[1]!, depth + 1), valuesOf(sum[2]!, depth + 1));
    if (!/^\w+$/.test(e) || depth > 3) return [];
    const out: string[] = [];
    for (const m of code.matchAll(new RegExp(String.raw`(?:^|[;\s(,])${e}\s*=\s*(?![=>])([^;\n]+)`, 'g'))) {
      const first = new RegExp(String.raw`^(?:pathlib\.|os\.path\.)?(?:Path\(|expanduser\()?\s*[rub]?${TEXT}\)?`).exec(m[1]!);
      out.push(...(first && !/^\s*[+/]/.test(m[1]!.slice(first[0].length)) ? [first[1] ?? first[2]!] : valuesOf(m[1]!.split(',')[0]!, depth + 1)));
    }
    // for p in ['a', 'b'], or for p, old, new in (('a', …), ('b', …))
    for (const m of code.matchAll(new RegExp(String.raw`for\s+\(?${e}\s*(,[^:\n]*?)?\)?\s+in\s*([[(][\s\S]*?[\])])\s*:`, 'g')))
      out.push(...(m[1] ? [...m[2]!.matchAll(new RegExp(String.raw`[[(]\s*${TEXT}\s*,`, 'g'))].map((x) => x[1] ?? x[2]!) : literals(m[2]!)));
    // def edit(p, old, new), then edit('a', …)
    for (const m of code.matchAll(/(?:def|function)\s+(\w+)\s*\(([^)]*)\)|(\w+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/g)) {
      const at = (m[2] ?? m[4]!).split(',').findIndex((p) => p.trim().replace(/[*:=][\s\S]*/, '').trim() === e);
      if (at !== 0) continue;
      for (const call of code.matchAll(new RegExp(String.raw`(?<!def\s)(?<!function\s)\b${m[1] ?? m[3]}\(\s*([^,()\n]+)`, 'g'))) out.push(...valuesOf(call[1]!, depth + 1));
    }
    return out;
  };
  const target = (e: string) => { const v = valuesOf(e); if (!v.length) unclear = true; found.push(...v); };
  const place = String.raw`([^,()\n]+(?:\([^()\n]*\))?)`;
  for (const m of code.matchAll(new RegExp(String.raw`\bopen\(\s*${place},\s*(?:mode\s*=\s*)?['"][rbt]*[wax+]`, 'g'))) target(m[1]!);
  for (const m of code.matchAll(new RegExp(String.raw`\b(?:writeFile|appendFile|createWriteStream|outputFile)(?:Sync)?\(\s*${place}`, 'g'))) target(m[1]!);
  for (const m of code.matchAll(/((?:pathlib\.)?Path\([^()\n]*\)|\b\w+)\.write_(?:text|bytes)\(/g)) target(m[1]!);
  // It writes somewhere we could not follow, such as a list that is filled first. Take the paths given to its helpers.
  const root = `/${cwd.split('/')[1]}/`;
  if (unclear)
    for (const m of code.matchAll(new RegExp(String.raw`(?<![.\w])(?!open\b|print\b|print\(|len\b|require\b|Path\b|exec|run\b|readFile)\w+\(\s*${TEXT}\s*,`, 'g'))) if (/^[\w.@$()~/-]+\.\w{1,10}$/.test(m[1] ?? m[2]!)) {
      const path = m[1] ?? m[2]!;
      if (!path.startsWith('/') || path.startsWith(root)) found.push(path);
    }
  return found;
}

/** Never throws: a strange command must not stop a session from being read. */
export function filesWritten(command: string, cwd = '/'): Written[] {
  try {
    return command.length > MAX ? [] : find(command, cwd);
  } catch {
    return [];
  }
}

function find(command: string, cwd: string): Written[] {
  const files = new Map<string, Written>();
  const put = (at: string, name: string, more: Omit<Written, 'path'> = {}) => {
    const home = /^\/(Users|home)\/[^/]+/.exec(cwd)?.[0];
    if (home && name.startsWith('~/')) name = home + name.slice(1);
    if (!name || name === '-' || at + name !== (at + name).replaceAll(UNKNOWN, '') || /[*?\n{}]/.test(name) || name.length > 1000) return;
    const path = posix.resolve(at, name);
    if (SCRATCH.test(path) && !(SCRATCH.test(cwd) && path.startsWith(`${cwd}/`))) return;
    if (!more.deleted && !posix.basename(path)) return;
    files.set(path, { path, ...more });
  };
  for (const c of split(command, cwd)) {
    const [name, ...args] = c.words.flat(), plain = args.filter((a) => !a.startsWith('-')), tool = posix.basename(name ?? '');
    const known = tool === 'cat' && !plain.length ? c.heredoc : undefined;
    for (const { to } of c.out) for (const t of to) put(c.cwd, t, known === undefined ? {} : { content: known });
    const all = (list: string[], more?: Omit<Written, 'path'>) => { for (const f of list) put(c.cwd, f, more); };
    const inPlace = args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'));
    if (tool === 'tee') all(plain, c.heredoc === undefined ? {} : { content: c.heredoc });
    else if ((tool === 'sed' || tool === 'gsed' || tool === 'perl') && inPlace) {
      const rest = [...args];
      const scripts = rest.some((a) => /^-[a-zA-Z]*e$/.test(a));
      const list: string[] = [];
      for (let i = 0; i < rest.length; i++) {
        if (/^-[a-zA-Z]*e$/.test(rest[i]!)) i++;
        else if (rest[i] === '-i' && rest[i + 1] === '') i++;
        else if (!rest[i]!.startsWith('-')) list.push(rest[i]!);
      }
      all(scripts ? list : list.slice(1));
    } else if (tool === 'curl' || tool === 'sips' || tool === 'wget') {
      for (const [i, a] of args.entries()) if (/^(-o|--output|--out|-O)$/.test(a) && !(tool === 'curl' && a === '-O') && args[i + 1]) put(c.cwd, args[i + 1]!);
    } else if (tool === 'touch') all(plain);
    else if (tool === 'rm' || tool === 'unlink') { if (!args.some((a) => /^-[a-zA-Z]*[rR]/.test(a))) all(plain, { deleted: true }); }
    else if (tool === 'git' && args[0] === 'rm' && !args.includes('--cached')) all(plain.slice(1), { deleted: true });
    else if (tool === 'mv' || tool === 'cp' || (tool === 'git' && args[0] === 'mv')) {
      const list = tool === 'git' ? plain.slice(1) : plain, to = list.pop();
      if (!to || !list.length || args.some((a) => /^-[a-zA-Z]*[rRa]/.test(a) && tool === 'cp')) continue;
      const folder = list.length > 1 || /(^|\/)\.{0,2}$/.test(to) || (!posix.extname(to) && Boolean(posix.extname(list[0]!)));
      for (const from of list) {
        if (tool !== 'cp') put(c.cwd, from, { deleted: true });
        put(c.cwd, folder ? posix.join(to, posix.basename(from)) : to);
      }
    } else if (/^(python[\d.]*|node|bun|deno|tsx|ruby)$/.test(tool)) {
      const inline = args.findIndex((a) => /^(-[a-zA-Z]*[ce]|--eval)$/.test(a));
      const code = inline >= 0 ? args[inline + 1] : c.heredoc;
      // What sys.argv holds: the script's own name, or "-", and then its arguments.
      const rest = args.slice(inline >= 0 ? inline + 2 : Math.max(0, args.indexOf('-') + 1));
      if (code) all(fromScript(code, tool.startsWith('python') ? ['-', ...rest] : ['', '', ...rest], c.cwd));
    }
  }
  return [...files.values()];
}
