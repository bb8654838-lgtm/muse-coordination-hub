import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SQLITE_DDL } from "./schema.mjs";
import { JsonStore } from "./json-store.mjs";
import { SqliteStore } from "./sqlite-store.mjs";

/**
 * Storage factory.
 *
 * Preference order:
 *   1. node:sqlite (built in from Node 22.5, no native build, no dependency)
 *   2. JSON file (works on any Node >= 20.9)
 *   3. in-memory JSON (works everywhere, resets on exit)
 *
 * `MUSE_PREVIEW_DRIVER=sqlite|json|memory` forces a driver, which the smoke
 * test uses to prove all three paths boot.
 */
export const DEFAULT_DB_DIR = path.join(os.homedir(), ".muse");
export const DEFAULT_DB_FILE = path.join(DEFAULT_DB_DIR, "preview.db");

export function resolveDbPath(explicitPath) {
  if (explicitPath) return explicitPath;
  if (process.env.MUSE_PREVIEW_DB) return process.env.MUSE_PREVIEW_DB;
  return DEFAULT_DB_FILE;
}

async function trySqlite(file, log) {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const store = SqliteStore.open(DatabaseSync, file, SQLITE_DDL);
    return store;
  } catch (err) {
    log(`node:sqlite unavailable (${err?.code ?? err?.name ?? "unknown"}) — falling back to JSON store`);
    return null;
  }
}

export async function openStore({ file = resolveDbPath(), driver = process.env.MUSE_PREVIEW_DRIVER, log = () => {} } = {}) {
  const forced = (driver ?? "").toLowerCase();

  if (forced === "memory") {
    return new JsonStore(":memory:");
  }

  if (forced === "json") {
    const jsonFile = file.replace(/\.db$/, ".json");
    return new JsonStore(jsonFile);
  }

  if (forced === "sqlite") {
    const { DatabaseSync } = await import("node:sqlite");
    return SqliteStore.open(DatabaseSync, file, SQLITE_DDL);
  }

  // Auto: make sure the parent directory exists before touching SQLite.
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    /* in-memory path or unwritable dir; SQLite attempt below will report */
  }

  const sqlite = await trySqlite(file, log);
  if (sqlite) return sqlite;

  const jsonFile = file.replace(/\.db$/, ".json");
  try {
    fs.mkdirSync(path.dirname(jsonFile), { recursive: true });
  } catch {
    /* fall through to memory */
  }
  try {
    return new JsonStore(jsonFile);
  } catch {
    log("json store unavailable — using in-memory store (data resets on exit)");
    return new JsonStore(":memory:");
  }
}
