import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";

// Loaded at evaluation time rather than link time so the CLI's warning filter
// (src/warnings.ts) is installed before node:sqlite emits its ExperimentalWarning.
const { DatabaseSync: SqliteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/**
 * Schema migrations live in code and run forward on every open. Each entry
 * is one SQL script; PRAGMA user_version tracks how many have been applied.
 * Append, never edit, once a migration has shipped.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE reservations (
    venue_id        TEXT NOT NULL,
    id              TEXT NOT NULL,
    business_date   TEXT NOT NULL,
    table_number    TEXT NOT NULL,
    guest_name      TEXT NOT NULL,
    party_size      INTEGER NOT NULL,
    reserved_at     TEXT NOT NULL,
    deposit_cents   INTEGER NOT NULL DEFAULT 0,
    minimum_cents   INTEGER,
    status          TEXT NOT NULL,
    host_name       TEXT,
    raw_json        TEXT NOT NULL,
    first_seen_at   TEXT NOT NULL,
    last_synced_at  TEXT NOT NULL,
    PRIMARY KEY (venue_id, id)
  );
  CREATE INDEX reservations_by_night ON reservations (venue_id, business_date);

  CREATE TABLE checks (
    venue_id             TEXT NOT NULL,
    id                   TEXT NOT NULL,
    source               TEXT NOT NULL,
    business_date        TEXT NOT NULL,
    table_number         TEXT,
    opened_at            TEXT NOT NULL,
    closed_at            TEXT NOT NULL,
    covers               INTEGER NOT NULL,
    subtotal_cents       INTEGER NOT NULL,
    tax_cents            INTEGER NOT NULL,
    service_charge_cents INTEGER NOT NULL,
    tip_cents            INTEGER NOT NULL,
    total_cents          INTEGER NOT NULL,
    server_name          TEXT,
    items_json           TEXT NOT NULL,
    tenders_json         TEXT NOT NULL,
    raw_json             TEXT NOT NULL,
    first_seen_at        TEXT NOT NULL,
    last_synced_at       TEXT NOT NULL,
    PRIMARY KEY (venue_id, id)
  );
  CREATE INDEX checks_by_night ON checks (venue_id, business_date);

  CREATE TABLE matches (
    venue_id              TEXT NOT NULL,
    business_date         TEXT NOT NULL,
    subject_key           TEXT NOT NULL,
    reservation_id        TEXT,
    check_id              TEXT,
    status                TEXT NOT NULL,
    score                 REAL NOT NULL,
    reasons_json          TEXT NOT NULL,
    flags_json            TEXT NOT NULL,
    arrival_delta_minutes REAL,
    run_id                INTEGER,
    computed_at           TEXT NOT NULL,
    PRIMARY KEY (venue_id, business_date, subject_key)
  );

  CREATE TABLE sync_runs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    venue_id      TEXT NOT NULL,
    business_date TEXT NOT NULL,
    kind          TEXT NOT NULL,
    source        TEXT NOT NULL,
    started_at    TEXT NOT NULL,
    finished_at   TEXT NOT NULL,
    duration_ms   INTEGER NOT NULL,
    fetched       INTEGER NOT NULL DEFAULT 0,
    inserted      INTEGER NOT NULL DEFAULT 0,
    updated       INTEGER NOT NULL DEFAULT 0,
    status        TEXT NOT NULL,
    error         TEXT
  );
  CREATE INDEX sync_runs_by_night ON sync_runs (venue_id, business_date, kind);
  `,
];

export type Database = DatabaseSync;

export function migrate(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  let version = row.user_version;
  let applied = 0;
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version];
    if (sql === undefined) break;
    db.exec("BEGIN");
    try {
      db.exec(sql);
      version += 1;
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec("COMMIT");
      applied += 1;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return applied;
}

/**
 * Open (creating if needed) and migrate a database. ":memory:" gives a
 * private in-memory database for tests. File databases run in WAL mode so a
 * report can read while a sync writes.
 */
export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new SqliteDatabase(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
  }
  migrate(db);
  return db;
}

/** Run `fn` inside a transaction. Rolls back on throw and rethrows. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
