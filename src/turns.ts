import type { Conversation } from './parse.ts';

/** One thing the user asked, and everything up to the next. */
export type Turn = { seq: number; last: number; title: string; time?: string; end?: string; steps: number; failed: number; edits: number };

/** Ids of the tool calls that failed. */
export const failures = (c: Conversation) =>
  new Set(c.messages.flatMap((m) => m.blocks.flatMap((b) => (b.kind === 'tool_result' && b.isError && b.toolUseId ? [b.toolUseId] : []))));

export function turnsOf(c: Conversation): Turn[] {
  const failed = failures(c);
  const turns: Turn[] = [];
  c.messages.forEach((m, i) => {
    const seq = i + 1;
    const said = m.role === 'user' ? m.blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('\n') : '';
    if (said || (m.role === 'user' && m.blocks.some((b) => b.images || b.files))) {
      const title = !said ? (m.blocks.find((b) => b.files)?.files![0]!.name ?? 'Image') : said.replace(/<[^>\n]{1,80}>/g, '').split('\n').map((l) => l.trim()).find(Boolean) ?? 'Message';
      turns.push({ seq, last: seq, title: title.slice(0, 160), time: m.time, steps: 0, failed: 0, edits: 0 });
    } else if (!turns.length) turns.push({ seq, last: seq, title: 'Start of session', time: m.time, steps: 0, failed: 0, edits: 0 });
    const turn = turns.at(-1)!;
    turn.last = seq;
    turn.end = m.time ?? turn.end;
    for (const b of m.blocks)
      if (b.kind === 'tool_call') {
        turn.steps++;
        if (b.toolUseId && failed.has(b.toolUseId)) turn.failed++;
        if (b.changes) turn.edits++;
      }
  });
  return turns;
}
