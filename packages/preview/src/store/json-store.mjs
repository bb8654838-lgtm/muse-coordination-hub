import fs from "node:fs";
import path from "node:path";

import { COLUMNS, PREVIEW_SCHEMA_VERSION } from "./schema.mjs";

/**
 * JSON file fallback, used when node:sqlite is unavailable (Node < 22.5).
 * Same method surface as SqliteStore so the server never branches on driver.
 * Data lives in one small file and is flushed synchronously on every write --
 * fine for a demo dataset of a few dozen rows.
 */
export class JsonStore {
  constructor(file) {
    this.file = file;
    this.driver = "json";
    this.data = { version: PREVIEW_SCHEMA_VERSION, tables: {} };
    for (const table of Object.keys(COLUMNS)) this.data.tables[table] = [];
    this._load();
  }

  _load() {
    try {
      if (this.file && this.file !== ":memory:" && fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
        for (const table of Object.keys(COLUMNS)) {
          this.data.tables[table] = Array.isArray(parsed?.tables?.[table])
            ? parsed.tables[table]
            : [];
        }
      }
    } catch {
      /* corrupt file -> start clean */
    }
  }

  _flush() {
    if (!this.file || this.file === ":memory:") return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), "utf8");
  }

  _rows(table) {
    if (!this.data.tables[table]) this.data.tables[table] = [];
    return this.data.tables[table];
  }

  get(table, id) {
    const row = this._rows(table).find((r) => r.id === id);
    return row ? structuredClone(row) : null;
  }

  _insert(table, row) {
    const record = {};
    for (const col of COLUMNS[table]) {
      if (col in row) record[col] = row[col] ?? null;
    }
    this._rows(table).push(record);
    this._flush();
    return structuredClone(record);
  }

  update(table, id, patch) {
    const row = this._rows(table).find((r) => r.id === id);
    if (!row) return null;
    for (const col of Object.keys(patch)) {
      if (COLUMNS[table].includes(col)) row[col] = patch[col] ?? null;
    }
    this._flush();
    return structuredClone(row);
  }

  delete(table, id) {
    const rows = this._rows(table);
    const index = rows.findIndex((r) => r.id === id);
    if (index === -1) return false;
    rows.splice(index, 1);
    this._flush();
    return true;
  }

  list(table, where = {}, { order = "created_at asc", limit = 1000 } = {}) {
    const keys = Object.keys(where);
    const filtered = this._rows(table).filter((row) =>
      keys.every((k) => String(row[k] ?? "") === String(where[k] ?? "")),
    );
    const [field, direction = "asc"] = order.split(/\s+/);
    const sorted = [...filtered].sort((a, b) => {
      const av = a[field] ?? "";
      const bv = b[field] ?? "";
      if (av === bv) return 0;
      const cmp = av > bv ? 1 : -1;
      return direction.toLowerCase() === "desc" ? -cmp : cmp;
    });
    return sorted.slice(0, limit).map((r) => structuredClone(r));
  }

  count(table, where = {}) {
    return this.list(table, where, { limit: Number.MAX_SAFE_INTEGER }).length;
  }

  claimTask({ taskId, agentId, leaseSeconds, now, leaseUntil }) {
    const task = this._rows("tasks").find((r) => r.id === taskId);
    if (!task) return null;
    if (task.status !== "PENDING") return null;
    if (task.locked_by && task.lease_expires_at && task.lease_expires_at >= now) return null;
    Object.assign(task, {
      status: "IN_PROGRESS",
      locked_by: agentId,
      locked_at: now,
      lease_expires_at: leaseUntil,
      updated_at: now,
    });
    this._flush();
    return structuredClone(task);
  }

  reapExpiredLeases(now) {
    const reaped = [];
    for (const task of this._rows("tasks")) {
      if (
        task.status === "IN_PROGRESS" &&
        task.lease_expires_at &&
        task.lease_expires_at < now
      ) {
        Object.assign(task, {
          status: "PENDING",
          locked_by: null,
          locked_at: null,
          lease_expires_at: null,
          updated_at: now,
        });
        reaped.push(task.id);
      }
    }
    if (reaped.length) this._flush();
    return reaped;
  }

  reset() {
    for (const table of Object.keys(COLUMNS)) this.data.tables[table] = [];
    this._flush();
  }

  close() {}
}
