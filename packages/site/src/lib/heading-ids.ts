/**
 * Heading-id helpers for the docs pages. `Docs.astro` attaches "#" anchor
 * links and `DocsToc.astro` builds the on-this-page nav — both must derive
 * the *same* slug from the same heading, so the logic lives here.
 */
export function slugifyHeading(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/**
 * Assign `h.id` if unset, deriving it from the heading text and de-duping
 * against `seen` plus ids already in the document. Adds the final id to
 * `seen`. Returns false when the heading text produces no usable slug —
 * callers should skip the heading entirely.
 */
export function ensureHeadingId(h: HTMLHeadingElement, seen: Set<string>): boolean {
  if (!h.id) {
    const base = slugifyHeading(h.textContent ?? "");
    if (!base) return false;
    let id = base;
    let i = 2;
    while (seen.has(id) || document.getElementById(id)) {
      id = `${base}-${i}`;
      i += 1;
    }
    h.id = id;
  }
  seen.add(h.id);
  return true;
}
