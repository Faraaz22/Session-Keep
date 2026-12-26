const parts = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);

/** False for anything that isn't a plain version number. */
export function isNewer(theirs: string, ours: string) {
  const a = parts(theirs), b = parts(ours);
  if (!a || !b) return false;
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at]! > b[at]!;
}
