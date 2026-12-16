/** The value when it is a non-negative safe integer, else null. Shared by fleet readers. */
export const nonNegInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
