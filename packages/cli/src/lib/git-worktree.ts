/**
 * `git worktree list --porcelain` parsing, shared by fleet GC and repo
 * hygiene. Plain `--porcelain` splits records on newlines; `-z` on NUL — this
 * parser accepts either, so the choice of `-z` stays local to each caller.
 */

export interface WorktreeInfo {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

/** One entry per `worktree ` record; attributes fold into the entry they follow. */
export function parseWorktreePorcelain(text: string): WorktreeInfo[] {
  const out: WorktreeInfo[] = [];
  let cur: WorktreeInfo | null = null;
  for (const rec of text.split(/\0|\r?\n/)) {
    if (rec.startsWith("worktree ")) {
      if (cur) out.push(cur);
      cur = {
        path: rec.slice("worktree ".length),
        head: "",
        branch: null,
        detached: false,
        locked: false,
        prunable: false,
      };
    } else if (cur) {
      if (rec.startsWith("HEAD ")) cur.head = rec.slice(5);
      else if (rec.startsWith("branch ")) cur.branch = rec.slice(7);
      else if (rec === "detached") cur.detached = true;
      else if (rec === "locked" || rec.startsWith("locked ")) cur.locked = true;
      else if (rec === "prunable" || rec.startsWith("prunable ")) cur.prunable = true;
    }
  }
  if (cur) out.push(cur);
  return out;
}
