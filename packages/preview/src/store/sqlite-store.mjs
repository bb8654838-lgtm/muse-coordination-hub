import { COLUMNS } from "./schema.mjs";

const JSON_COLS = new Set(["member_agent_ids", "mentions", "metadata", "payload"]);

function decodeRow(table, row) {
  if (!row) return null;
  const out = { ...row };
  for (const col of COLUMNS[table]) {
    if (JSON_COLS.has(col) && typeof out[col] === "string") {
      try {
        out[col] = JSON.parse(out[col]);
      } catch {
        out[col] = col === "metadata" || col === "payload" ? {} : [];
      }
    }
  }
  return out;
}

function encodeValue(col, value) {
  if (value === undefined || value === null) return value ?? null;
  if (JSON_COLS.has(col)) return JSON.stringify(value);
  return value;
}

/**
 * Minimal statement cache around node:sqlite's synchronous API.
 */
export class SqliteStore {
  constructor(db, { file = ":memory:" } = {}) {
    this.db = db;
    this.file = file;
    this.driver = "sqlite";
  }

  static open(DatabaseSync, file, ddl) {
    const db = new DatabaseSync(file);
    db.exec("pragma journal_mode = WAL");
    db.exec("pragma foreign_keys = ON");
    for (const statement of ddl) db.exec(statement);
    return new SqliteStore(db, { file });
  }

  _all(sql, params = []) {
    return this.db.prepare(sql).all(...params);
  }

  _get(sql, params = []) {
    return this.db.prepare(sql).get(...params) ?? null;
  }

  _run(sql, params = []) {
    return this.db.prepare(sql).run(...params);
  }

  _insert(table, row) {
    const cols = COLUMNS[table].filter((c) => c in row);
    const sql = `insert into ${table} (${cols.join(", ")}) values (${cols.map(() => "?").join(", ")})`;
    this._run(
      sql,
      cols.map((c) => encodeValue(c, row[c])),
    );
    return decodeRow(table, this.get(table, row.id));
  }

  get(table, id) {
    return decodeRow(table, this._get(`select * from ${table} where id = ?`, [id]));
  }

  update(table, id, patch) {
    const cols = Object.keys(patch).filter((c) => COLUMNS[table].includes(c));
    if (cols.length === 0) return this.get(table, id);
    const sql = `update ${table} set ${cols.map((c) => `${c} = ?`).join(", ")} where id = ?`;
    this._run(sql, [...cols.map((c) => encodeValue(c, patch[c])), id]);
    return this.get(table, id);
  }

  delete(table, id) {
    const res = this._run(`delete from ${table} where id = ?`, [id]);
    return Number(res?.changes ?? 0) > 0;
  }

  list(table, where = {}, { order = "created_at asc", limit = 1000 } = {}) {
    const keys = Object.keys(where);
    const clause = keys.length ? `where ${keys.map((k) => `${k} = ?`).join(" and ")}` : "";
    const rows = this._all(
      `select * from ${table} ${clause} order by ${order} limit ?`,
      [...keys.map((k) => encodeValue(k, where[k])), limit],
    );
    return rows.map((r) => decodeRow(table, r));
  }

  count(table, where = {}) {
    const keys = Object.keys(where);
    const clause = keys.length ? `where ${keys.map((k) => `${k} = ?`).join(" and ")}` : "";
    const row = this._get(
      `select count(*) as c from ${table} ${clause}`,
      keys.map((k) => encodeValue(k, where[k])),
    );
    return Number(row?.c ?? 0);
  }

  /**
   * Atomic compare-and-swap claim: only one caller can move a PENDING task
   * to IN_PROGRESS. Mirrors the Postgres `for update skip locked` behaviour
   * using a conditional update + changes count.
   */
  claimTask({ taskId, agentId, leaseSeconds, now, leaseUntil }) {
    const res = this._run(
      `update tasks
          set status = 'IN_PROGRESS',
              locked_by = ?,
              locked_at = ?,
              lease_expires_at = ?,
              updated_at = ?
        where id = ?
          and status = 'PENDING'
          and (locked_by is null or lease_expires_at is null or lease_expires_at < ?)`,
      [agentId, now, leaseUntil, now, taskId, now],
    );
    if (Number(res?.changes ?? 0) === 0) return null;
    return this.get("tasks", taskId);
  }

  /** Reap leases that expired so a dead agent cannot wedge the queue. */
  reapExpiredLeases(now) {
    const stale = this._all(
      `select id from tasks
        where status = 'IN_PROGRESS'
          and lease_expires_at is not null
          and lease_expires_at < ?`,
      [now],
    );
    for (const row of stale) {
      this.update("tasks", row.id, {
        status: "PENDING",
        locked_by: null,
        locked_at: null,
        lease_expires_at: null,
        updated_at: now,
      });
    }
    return stale.map((r) => r.id);
  }

  reset() {
    for (const table of ["events", "messages", "tasks", "channels", "agents", "workspaces"]) {
      this._run(`delete from ${table}`);
    }
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}
