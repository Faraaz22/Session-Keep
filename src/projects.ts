/** Which projects the sidebar shows, and which are unfolded. Projects are named by their folder in Claude's own files. */
export type SidebarView = {
  /** True when only the chosen projects are shown. */
  only: boolean;
  chosen: string[];
  /** Projects the user has seen in the list to choose from. Any other counts as new. */
  known: string[];
  open: string[];
  /** The project being read opens by itself, unless the user closed it. */
  shut?: string;
  /** True when the user folded the recent sessions away. */
  recentShut?: boolean;
};
export const EVERYTHING: SidebarView = { only: false, chosen: [], known: [], open: [] };

export const projectOf = (sessionKey: string) => sessionKey.slice(0, sessionKey.lastIndexOf('/'));

/** Names for the sidebar. Folders with the same name also show as much of their path as it takes to tell them apart. */
export function projectLabels(projects: { dir: string; name: string; path: string | null }[]): Map<string, string> {
  const labels = new Map(projects.map((p) => [p.dir, p.name]));
  const same = new Map<string, typeof projects>();
  for (const p of projects) same.set(p.name, [...(same.get(p.name) ?? []), p]);
  for (const group of same.values()) {
    if (group.length < 2) continue;
    const parents = group.map((p) => (p.path ?? '').split('/').filter(Boolean).slice(0, -1));
    const longest = Math.max(...parents.map((p) => p.length));
    let shown = parents.map(() => '');
    for (let n = 1; n <= longest && new Set(shown).size < group.length; n++) shown = parents.map((p) => p.slice(-n).join('/'));
    const clear = new Set(shown).size === group.length;
    group.forEach((p, i) => labels.set(p.dir, `${p.name} (${(clear && shown[i]) || p.dir})`));
  }
  return labels;
}
