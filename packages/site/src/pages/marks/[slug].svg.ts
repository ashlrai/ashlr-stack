import type { APIRoute } from "astro";
import { getIconPath } from "../../lib/icons";
import { PROVIDERS } from "../../lib/providers";

export function getStaticPaths() {
  return PROVIDERS.map(({ slug, color }) => ({ params: { slug }, props: { color } }));
}

export const GET: APIRoute = ({ params, props }) => {
  const path = getIconPath(params.slug ?? "");
  if (!path) throw new Error(`Missing catalog mark for ${params.slug}`);
  // Lift very dark brand colors so the entire silhouette reads on obsidian.
  const fill = `color-mix(in srgb, #${props.color} 78%, white)`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="${fill}" fill-rule="${params.slug === "postmark" ? "evenodd" : "nonzero"}" d="${path}"/></svg>`;
  return new Response(svg, { headers: { "Content-Type": "image/svg+xml" } });
};
