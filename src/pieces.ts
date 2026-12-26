export const CHUNK = 1024 * 1024;
/** Images and other files are embedded as long runs of base64. Shorter runs are not worth a piece of their own. */
export const RUN = 16 * 1024;

const BASE64 = new Uint8Array(256);
for (const c of Buffer.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=')) BASE64[c] = 1;

/** Where the next run of at least RUN bytes starts, or where the last unfinished one does. Looks at few bytes, by checking backwards. */
function nextRun(buf: Buffer, from: number): { start: number; whole: boolean } {
  let i = from;
  while (i + RUN <= buf.length) {
    let j = i + RUN - 1;
    while (j >= i && BASE64[buf[j]!]) j--;
    if (j < i) return { start: i, whole: true };
    i = j + 1;
  }
  let start = buf.length;
  while (start > i && BASE64[buf[start - 1]!]) start--;
  return { start, whole: false };
}

/**
 * Cuts content into pieces of up to 1 MB, with every embedded file in pieces of its own. Claude Code
 * writes the same image many times, and equal pieces are stored once. The cuts depend only on the
 * content, never on how it arrives. Joining the pieces gives back exactly what went in.
 */
export function* pieces(parts: Iterable<Buffer>): Generator<Buffer> {
  let buf: Buffer = Buffer.alloc(0);
  let inRun = false;
  const step = function* (last: boolean): Generator<Buffer> {
    let at = 0;
    for (;;) {
      let end: number, ended: boolean;
      if (inRun) {
        end = at;
        while (end < buf.length && BASE64[buf[end]!]) end++;
        ended = last || end < buf.length;
      } else {
        const run = nextRun(buf, at);
        end = last && !run.whole ? buf.length : run.start;
        ended = last || run.whole;
      }
      for (; end - at >= CHUNK; at += CHUNK) yield buf.subarray(at, at + CHUNK);
      if (!ended) break;
      if (end > at) yield buf.subarray(at, end);
      at = end;
      if (at === buf.length) break;
      inRun = !inRun;
    }
    buf = buf.subarray(at);
  };
  // Content can arrive in tiny parts, so gather some before looking.
  let waiting: Buffer[] = [], held = 0;
  const gather = () => {
    buf = Buffer.concat([buf, ...waiting]);
    waiting = [];
    held = 0;
  };
  for (const part of parts) {
    waiting.push(part);
    if ((held += part.length) < CHUNK / 2) continue;
    gather();
    yield* step(false);
  }
  gather();
  yield* step(true);
}
