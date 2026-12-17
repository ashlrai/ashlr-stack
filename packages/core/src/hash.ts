import { createHash } from "node:crypto";

/** Hex SHA-256 of a string or buffer. The one place this is spelled out. */
export const sha256Hex = (data: Buffer | string): string =>
  createHash("sha256").update(data).digest("hex");
