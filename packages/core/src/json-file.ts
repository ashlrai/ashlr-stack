import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export function parseJsonText<T>(text: string): T {
  return JSON.parse(text) as T;
}

export function formatJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function readJsonFile<T>(path: string): Promise<T> {
  return parseJsonText(await readFile(path, "utf-8"));
}

export async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, formatJson(value), "utf-8");
}

export async function atomicWriteText(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.stack-tmp-${process.pid}`;
  await writeFile(tmp, data, "utf-8");
  await rename(tmp, path);
}

export async function atomicWriteJsonFile(path: string, value: unknown): Promise<void> {
  await atomicWriteText(path, formatJson(value));
}
