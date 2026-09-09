import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS, migrate, openDatabase, type Database } from "../src/store/db.js";
import {
  listChecks, listMatches, listReservations, listSyncRuns, matchSubjectKey,
  recordSyncRun, saveMatches, upsertChecks, upsertReservations,
} from "../src/store/repositories.js";
import { at, check, reservation } from "./helpers.js";

let db: Database;

beforeEach(() => {
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
});

describe("migrations", () => {
  it("applies every migration once and is a no-op afterwards", () => {
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    expect(version).toBe(MIGRATIONS.length);
    expect(migrate(db)).toBe(0);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(["reservations", "checks", "matches", "sync_runs"]));
  });
});

describe("reservations", () => {
  it("upserting the same reservation twice leaves one row and reports inserted then updated", () => {
    const r = reservation({ id: "tl_1", guestName: "First" });
    expect(upsertReservations(db, [r])).toEqual({ inserted: 1, updated: 0 });
    expect(upsertReservations(db, [{ ...r, guestName: "Renamed", partySize: 9 }])).toEqual({ inserted: 0, updated: 1 });
    const rows = listReservations(db, "test", "2026-09-04");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "tl_1", guestName: "Renamed", partySize: 9 });
  });

  it("keys on venue and id, so two venues can share an id", () => {
    upsertReservations(db, [reservation({ id: "same", venueId: "a" }), reservation({ id: "same", venueId: "b" })]);
    expect(listReservations(db, "a", "2026-09-04")).toHaveLength(1);
    expect(listReservations(db, "b", "2026-09-04")).toHaveLength(1);
  });

  it("round-trips every field including the raw payload", () => {
    const r = reservation({ id: "x", depositCents: 25000, minimumCents: 150000, hostName: "Ava", raw: { nested: { ok: true } }, reservedAt: at("23:15") });
    upsertReservations(db, [r]);
    expect(listReservations(db, "test", "2026-09-04")[0]).toEqual(r);
  });

  it("preserves first_seen_at across updates", () => {
    upsertReservations(db, [reservation({ id: "x" })], "2026-09-05T08:00:00Z");
    upsertReservations(db, [reservation({ id: "x" })], "2026-09-06T08:00:00Z");
    const row = db.prepare("SELECT first_seen_at, last_synced_at FROM reservations WHERE id = 'x'").get() as { first_seen_at: string; last_synced_at: string };
    expect(row).toEqual({ first_seen_at: "2026-09-05T08:00:00Z", last_synced_at: "2026-09-06T08:00:00Z" });
  });
});

describe("checks", () => {
  it("upserting twice is idempotent", () => {
    const c = check({ id: "un_1" });
    expect(upsertChecks(db, [c, c])).toEqual({ inserted: 1, updated: 1 });
    expect(upsertChecks(db, [c])).toEqual({ inserted: 0, updated: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM checks").get()).toEqual({ n: 1 });
  });

  it("round-trips items, tenders, and null table numbers", () => {
    const c = check({
      id: "un_2",
      tableNumber: null,
      items: [{ name: "Old fashioned", quantity: 2, unitPriceCents: 1700, totalCents: 3400, category: "Cocktails" }],
      tenders: [{ type: "card", amountCents: 3400, label: "AMEX" }],
    });
    upsertChecks(db, [c]);
    expect(listChecks(db, "test", "2026-09-04")[0]).toEqual(c);
  });

  it("filters by business date", () => {
    upsertChecks(db, [check({ id: "a", businessDate: "2026-09-04" }), check({ id: "b", businessDate: "2026-09-05" })]);
    expect(listChecks(db, "test", "2026-09-04").map((c) => c.id)).toEqual(["a"]);
  });
});

describe("matches", () => {
  it("replaces the night's match set atomically and never duplicates", () => {
    const m1 = { reservationId: "r1", checkId: "c1", status: "matched" as const, score: 90, reasons: [], flags: [], arrivalDeltaMinutes: 5 };
    const m2 = { reservationId: null, checkId: "c9", status: "walk_in" as const, score: 0, reasons: [], flags: [], arrivalDeltaMinutes: null };
    expect(saveMatches(db, "test", "2026-09-04", [m1, m2])).toBe(2);
    expect(saveMatches(db, "test", "2026-09-04", [m1])).toBe(1);
    expect(listMatches(db, "test", "2026-09-04")).toEqual([m1]);
  });

  it("derives the natural key from the reservation, else the check", () => {
    expect(matchSubjectKey({ reservationId: "r", checkId: "c", status: "matched", score: 1, reasons: [], flags: [], arrivalDeltaMinutes: 0 })).toBe("r:r");
    expect(matchSubjectKey({ reservationId: null, checkId: "c", status: "walk_in", score: 0, reasons: [], flags: [], arrivalDeltaMinutes: null })).toBe("c:c");
    expect(() => matchSubjectKey({ reservationId: null, checkId: null, status: "walk_in", score: 0, reasons: [], flags: [], arrivalDeltaMinutes: null })).toThrow();
  });

  it("rolls back the whole save when one row is invalid", () => {
    const good = { reservationId: "r1", checkId: "c1", status: "matched" as const, score: 90, reasons: [], flags: [], arrivalDeltaMinutes: 5 };
    saveMatches(db, "test", "2026-09-04", [good]);
    const bad = { reservationId: null, checkId: null, status: "walk_in" as const, score: 0, reasons: [], flags: [], arrivalDeltaMinutes: null };
    expect(() => saveMatches(db, "test", "2026-09-04", [bad])).toThrow();
    expect(listMatches(db, "test", "2026-09-04")).toEqual([good]);
  });
});

describe("sync runs", () => {
  it("records runs with counts and durations in order", () => {
    const base = { venueId: "test", businessDate: "2026-09-04", source: "tablelist(fixture)", startedAt: "s", finishedAt: "f", durationMs: 12, fetched: 28, inserted: 28, updated: 0 };
    const id1 = recordSyncRun(db, { ...base, kind: "reservations", status: "ok", error: null });
    const id2 = recordSyncRun(db, { ...base, kind: "checks", status: "error", error: "HTTP 503", fetched: 0, inserted: 0 });
    expect(id2).toBe(id1 + 1);
    const runs = listSyncRuns(db, "test", "2026-09-04");
    expect(runs.map((r) => [r.kind, r.status, r.fetched, r.error])).toEqual([
      ["reservations", "ok", 28, null],
      ["checks", "error", 0, "HTTP 503"],
    ]);
  });
});
