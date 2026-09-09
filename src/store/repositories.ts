import type { BusinessDate, Check, Match, Reservation } from "../domain/models.js";
import { transaction, type Database } from "./db.js";

export interface UpsertCounts {
  inserted: number;
  updated: number;
}

/* ------------------------------------------------------------------ */
/* Reservations                                                         */
/* ------------------------------------------------------------------ */

interface ReservationRow {
  venue_id: string;
  id: string;
  business_date: string;
  table_number: string;
  guest_name: string;
  party_size: number;
  reserved_at: string;
  deposit_cents: number;
  minimum_cents: number | null;
  status: string;
  host_name: string | null;
  raw_json: string;
}

function toReservation(row: ReservationRow): Reservation {
  return {
    id: row.id,
    venueId: row.venue_id,
    businessDate: row.business_date,
    tableNumber: row.table_number,
    guestName: row.guest_name,
    partySize: row.party_size,
    reservedAt: row.reserved_at,
    depositCents: row.deposit_cents,
    minimumCents: row.minimum_cents,
    status: row.status as Reservation["status"],
    hostName: row.host_name,
    raw: JSON.parse(row.raw_json),
  };
}

/** Insert or update on (venue_id, id). Running twice with the same input leaves one row. */
export function upsertReservations(db: Database, reservations: Reservation[], now: string = new Date().toISOString()): UpsertCounts {
  const exists = db.prepare("SELECT 1 FROM reservations WHERE venue_id = ? AND id = ?");
  const upsert = db.prepare(`
    INSERT INTO reservations (venue_id, id, business_date, table_number, guest_name, party_size, reserved_at,
      deposit_cents, minimum_cents, status, host_name, raw_json, first_seen_at, last_synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (venue_id, id) DO UPDATE SET
      business_date = excluded.business_date,
      table_number = excluded.table_number,
      guest_name = excluded.guest_name,
      party_size = excluded.party_size,
      reserved_at = excluded.reserved_at,
      deposit_cents = excluded.deposit_cents,
      minimum_cents = excluded.minimum_cents,
      status = excluded.status,
      host_name = excluded.host_name,
      raw_json = excluded.raw_json,
      last_synced_at = excluded.last_synced_at
  `);
  return transaction(db, () => {
    const counts: UpsertCounts = { inserted: 0, updated: 0 };
    for (const r of reservations) {
      const existed = exists.get(r.venueId, r.id) !== undefined;
      upsert.run(
        r.venueId, r.id, r.businessDate, r.tableNumber, r.guestName, r.partySize, r.reservedAt,
        r.depositCents, r.minimumCents, r.status, r.hostName, JSON.stringify(r.raw), now, now,
      );
      if (existed) counts.updated += 1;
      else counts.inserted += 1;
    }
    return counts;
  });
}

export function listReservations(db: Database, venueId: string, businessDate: BusinessDate): Reservation[] {
  const rows = db
    .prepare("SELECT * FROM reservations WHERE venue_id = ? AND business_date = ? ORDER BY reserved_at, id")
    .all(venueId, businessDate) as unknown as ReservationRow[];
  return rows.map(toReservation);
}

/* ------------------------------------------------------------------ */
/* Checks                                                               */
/* ------------------------------------------------------------------ */

interface CheckRow {
  venue_id: string;
  id: string;
  source: string;
  business_date: string;
  table_number: string | null;
  opened_at: string;
  closed_at: string;
  covers: number;
  subtotal_cents: number;
  tax_cents: number;
  service_charge_cents: number;
  tip_cents: number;
  total_cents: number;
  server_name: string | null;
  items_json: string;
  tenders_json: string;
  raw_json: string;
}

function toCheck(row: CheckRow): Check {
  return {
    id: row.id,
    venueId: row.venue_id,
    source: row.source as Check["source"],
    businessDate: row.business_date,
    tableNumber: row.table_number,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    covers: row.covers,
    subtotalCents: row.subtotal_cents,
    taxCents: row.tax_cents,
    serviceChargeCents: row.service_charge_cents,
    tipCents: row.tip_cents,
    totalCents: row.total_cents,
    serverName: row.server_name,
    items: JSON.parse(row.items_json),
    tenders: JSON.parse(row.tenders_json),
    raw: JSON.parse(row.raw_json),
  };
}

export function upsertChecks(db: Database, checks: Check[], now: string = new Date().toISOString()): UpsertCounts {
  const exists = db.prepare("SELECT 1 FROM checks WHERE venue_id = ? AND id = ?");
  const upsert = db.prepare(`
    INSERT INTO checks (venue_id, id, source, business_date, table_number, opened_at, closed_at, covers,
      subtotal_cents, tax_cents, service_charge_cents, tip_cents, total_cents, server_name,
      items_json, tenders_json, raw_json, first_seen_at, last_synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (venue_id, id) DO UPDATE SET
      source = excluded.source,
      business_date = excluded.business_date,
      table_number = excluded.table_number,
      opened_at = excluded.opened_at,
      closed_at = excluded.closed_at,
      covers = excluded.covers,
      subtotal_cents = excluded.subtotal_cents,
      tax_cents = excluded.tax_cents,
      service_charge_cents = excluded.service_charge_cents,
      tip_cents = excluded.tip_cents,
      total_cents = excluded.total_cents,
      server_name = excluded.server_name,
      items_json = excluded.items_json,
      tenders_json = excluded.tenders_json,
      raw_json = excluded.raw_json,
      last_synced_at = excluded.last_synced_at
  `);
  return transaction(db, () => {
    const counts: UpsertCounts = { inserted: 0, updated: 0 };
    for (const c of checks) {
      const existed = exists.get(c.venueId, c.id) !== undefined;
      upsert.run(
        c.venueId, c.id, c.source, c.businessDate, c.tableNumber, c.openedAt, c.closedAt, c.covers,
        c.subtotalCents, c.taxCents, c.serviceChargeCents, c.tipCents, c.totalCents, c.serverName,
        JSON.stringify(c.items), JSON.stringify(c.tenders), JSON.stringify(c.raw), now, now,
      );
      if (existed) counts.updated += 1;
      else counts.inserted += 1;
    }
    return counts;
  });
}

export function listChecks(db: Database, venueId: string, businessDate: BusinessDate): Check[] {
  const rows = db
    .prepare("SELECT * FROM checks WHERE venue_id = ? AND business_date = ? ORDER BY opened_at, id")
    .all(venueId, businessDate) as unknown as CheckRow[];
  return rows.map(toCheck);
}

/* ------------------------------------------------------------------ */
/* Matches                                                              */
/* ------------------------------------------------------------------ */

interface MatchRow {
  reservation_id: string | null;
  check_id: string | null;
  status: string;
  score: number;
  reasons_json: string;
  flags_json: string;
  arrival_delta_minutes: number | null;
}

/** Natural key for a match row: the reservation when there is one, otherwise the check. */
export function matchSubjectKey(match: Match): string {
  if (match.reservationId !== null) return `r:${match.reservationId}`;
  if (match.checkId !== null) return `c:${match.checkId}`;
  throw new Error("A match must reference a reservation or a check");
}

/**
 * Replace the match set for one venue-night atomically. Deleting first means
 * a reservation that disappeared upstream does not leave a stale row behind;
 * the primary key means the same match can never be stored twice.
 */
export function saveMatches(
  db: Database,
  venueId: string,
  businessDate: BusinessDate,
  matches: Match[],
  runId: number | null = null,
  now: string = new Date().toISOString(),
): number {
  const insert = db.prepare(`
    INSERT INTO matches (venue_id, business_date, subject_key, reservation_id, check_id, status, score,
      reasons_json, flags_json, arrival_delta_minutes, run_id, computed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  return transaction(db, () => {
    db.prepare("DELETE FROM matches WHERE venue_id = ? AND business_date = ?").run(venueId, businessDate);
    for (const m of matches) {
      insert.run(
        venueId, businessDate, matchSubjectKey(m), m.reservationId, m.checkId, m.status, m.score,
        JSON.stringify(m.reasons), JSON.stringify(m.flags), m.arrivalDeltaMinutes, runId, now,
      );
    }
    return matches.length;
  });
}

export function listMatches(db: Database, venueId: string, businessDate: BusinessDate): Match[] {
  const rows = db
    .prepare("SELECT * FROM matches WHERE venue_id = ? AND business_date = ? ORDER BY subject_key")
    .all(venueId, businessDate) as unknown as MatchRow[];
  return rows.map((row) => ({
    reservationId: row.reservation_id,
    checkId: row.check_id,
    status: row.status as Match["status"],
    score: row.score,
    reasons: JSON.parse(row.reasons_json),
    flags: JSON.parse(row.flags_json),
    arrivalDeltaMinutes: row.arrival_delta_minutes,
  }));
}

/* ------------------------------------------------------------------ */
/* Sync runs                                                            */
/* ------------------------------------------------------------------ */

export type SyncKind = "reservations" | "checks" | "match";

export interface SyncRun {
  id?: number;
  venueId: string;
  businessDate: BusinessDate;
  kind: SyncKind;
  source: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  fetched: number;
  inserted: number;
  updated: number;
  status: "ok" | "error";
  error: string | null;
}

export function recordSyncRun(db: Database, run: SyncRun): number {
  const result = db
    .prepare(`
      INSERT INTO sync_runs (venue_id, business_date, kind, source, started_at, finished_at, duration_ms,
        fetched, inserted, updated, status, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      run.venueId, run.businessDate, run.kind, run.source, run.startedAt, run.finishedAt, run.durationMs,
      run.fetched, run.inserted, run.updated, run.status, run.error,
    );
  return Number(result.lastInsertRowid);
}

export function listSyncRuns(db: Database, venueId: string, businessDate: BusinessDate): SyncRun[] {
  const rows = db
    .prepare("SELECT * FROM sync_runs WHERE venue_id = ? AND business_date = ? ORDER BY id")
    .all(venueId, businessDate) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: r["id"] as number,
    venueId: r["venue_id"] as string,
    businessDate: r["business_date"] as string,
    kind: r["kind"] as SyncKind,
    source: r["source"] as string,
    startedAt: r["started_at"] as string,
    finishedAt: r["finished_at"] as string,
    durationMs: r["duration_ms"] as number,
    fetched: r["fetched"] as number,
    inserted: r["inserted"] as number,
    updated: r["updated"] as number,
    status: r["status"] as "ok" | "error",
    error: (r["error"] as string | null) ?? null,
  }));
}
