/** True for a plain JSON object (not null, not an array). Shared by fleet readers. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
