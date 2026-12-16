import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import type { Check, Match, Reservation } from "../src/domain/models.js";
import { loadVenueConfig, type VenueConfig } from "../src/domain/venue.js";
import { matchNight } from "../src/matching/engine.js";
import { buildNightlyReport, type NightlyReport } from "../src/reports/nightly.js";
import { formatMoney, renderMinimumsCsv, renderMinimumsText, renderNightlyCsv, renderNightlyText, renderTextTable, toCsv } from "../src/reports/render.js";
import { buildMinimumsReport, effectiveMinimumCents, type MinimumsReport } from "../src/reports/tableMinimums.js";
import { createPosAdapter } from "../src/sources/pos/pos.js";
import { createTableListSource } from "../src/sources/tablelist/client.js";
import { openDatabase } from "../src/store/db.js";
import { listChecks, listReservations } from "../src/store/repositories.js";
import { syncChecks } from "../src/sync/syncChecks.js";
import { syncReservations } from "../src/sync/syncReservations.js";
import { at, check, reservation, testVenue } from "./helpers.js";

const DATE = "2026-09-04";

/** The full fixture night, pulled through the real sources and store, matched by the real engine. */
async function loadFixtureNight(venueId: string) {
  const config = loadConfig({});
  const venue = loadVenueConfig(venueId, config.venuesDir);
  const db = openDatabase(":memory:");
  const res = await syncReservations(db, createTableListSource(config, venue), venue, DATE);
  const chk = await syncChecks(db, createPosAdapter(config, venue), venue, DATE);
  const reservations = listReservations(db, venue.id, DATE);
  const checks = listChecks(db, venue.id, DATE);
  const matches = matchNight({ reservations, checks, venue });
  db.close();
  return { venue, reservations, checks, matches, syncCounts: { res, chk } };
}

describe("luna fixture night (Union)", () => {
  let venue: VenueConfig;
  let reservations: Reservation[];
  let checks: Check[];
  let matches: Match[];
  let nightly: NightlyReport;
  let minimums: MinimumsReport;

  beforeAll(async () => {
    const night = await loadFixtureNight("luna");
    ({ venue, reservations, checks, matches } = night);
    expect(night.syncCounts.res).toMatchObject({ fetched: 28, inserted: 28, updated: 0 });
    // 41 raw checks on the wire (one voided), 40 closed.
    expect(night.syncCounts.chk).toMatchObject({ fetched: 40, inserted: 40, updated: 0 });
    const input = { venue, businessDate: DATE, reservations, checks, matches };
    nightly = buildNightlyReport(input);
    minimums = buildMinimumsReport(input);
  });

  it("pulls both pages of reservations and both cursor pages of checks", () => {
    expect(reservations).toHaveLength(28);
    expect(checks).toHaveLength(40);
    expect(checks.filter((c) => c.tableNumber === null)).toHaveLength(10);
  });

  it("produces the expected reservation outcomes", () => {
    expect(nightly.reservations).toEqual({
      reservations: 28,
      matched: 25,
      needsReview: 0,
      unmatched: 0,
      noShow: 3,
      lateArrivals: 1,
      tableMoves: 2,
      walkIns: 4,
      possibleSplits: 1,
      matchedPct: 89.3,
      noShowPct: 10.7,
    });
  });

  it("names the no-shows, the late arrival, the moved tables, and the split", () => {
    const byGuest = new Map(reservations.map((r) => [r.id, r.guestName]));
    const guests = (pred: (m: Match) => boolean) => matches.filter(pred).map((m) => byGuest.get(m.reservationId ?? "")).sort();
    expect(guests((m) => m.status === "no_show")).toEqual(["Chen Wei", "Henrik Lund", "Tomasz Nowak"]);
    expect(guests((m) => m.flags.includes("late_arrival"))).toEqual(["Jae-won Park"]);
    expect(guests((m) => m.flags.includes("table_moved"))).toEqual(["Alessia Romano", "Lucas Ferreira"]);
    const split = matches.filter((m) => m.flags.includes("possible_split"));
    expect(split).toHaveLength(1);
    expect(split[0]?.reasons[0]?.detail).toContain("Yuki Tanaka");
    const walkIns = matches.filter((m) => m.status === "walk_in").map((m) => checks.find((c) => c.id === m.checkId)?.tableNumber).sort();
    expect(walkIns).toEqual(["105", "203", "302", "402"]);
  });

  it("totals covers and revenue by section with host stations", () => {
    expect(nightly.checks).toEqual({ total: 40, covers: 174, onMappedTables: 30, unmapped: 10 });
    expect(nightly.revenue.sections.map((s) => [s.section, s.hostStation, s.checks, s.covers, s.subtotalCents])).toEqual([
      ["Skyline", "Skyline host", 9, 58, 3120900],
      ["Terrace", "Terrace host", 9, 44, 1660200],
      ["Lounge", "Lounge host", 7, 34, 788300],
      ["Bar Rail", "Bar host", 5, 19, 285900],
      ["Main Bar", "", 10, 19, 110900],
    ]);
    expect(nightly.revenue).toMatchObject({ subtotalCents: 5966200, serviceChargeCents: 1171060, totalCents: 7651692 });
    expect(nightly.revenue.sections.reduce((s, x) => s + x.subtotalCents, 0)).toBe(nightly.revenue.subtotalCents);
  });

  it("reconciles deposits: applied, not applied, forfeited", () => {
    expect(nightly.deposits).toMatchObject({
      collectedCents: 725000,
      appliedCents: 650000,
      notAppliedCents: 25000,
      forfeitedCents: 50000,
      unresolvedCents: 0,
    });
    const attention = nightly.deposits.lines.filter((l) => l.outcome !== "applied").map((l) => [l.guestName, l.outcome]);
    expect(attention).toEqual([["Mateo Ibarra", "not_applied"], ["Chen Wei", "forfeited"]]);
  });

  it("reports minimums with two shortfalls and the exact totals", () => {
    expect(minimums.summary).toEqual({
      tables: 28,
      met: 23,
      short: 2,
      noShow: 3,
      needsReview: 0,
      unmatched: 0,
      minimumCents: 5890000,
      spendCents: 5659500,
      shortfallCents: 124200,
    });
    const short = minimums.rows.filter((r) => r.status === "short").map((r) => [r.tableNumber, r.guestName, r.spendCents, r.shortfallCents]);
    expect(short).toEqual([
      ["102", "Simone Bertrand", 328600, 71400],
      ["201", "Kwame Mensah", 197200, 52800],
    ]);
  });

  it("credits the moved party's spend to the reserved table and shows where they sat", () => {
    const moved = minimums.rows.find((r) => r.guestName === "Alessia Romano");
    expect(moved).toMatchObject({ tableNumber: "104", seatedTable: "105", status: "met", spendCents: 373900, minimumCents: 350000 });
  });

  it("uses the TableList minimum over the venue default when present", () => {
    const early = minimums.rows.find((r) => r.guestName === "Hannah Lindqvist");
    expect(early).toMatchObject({ tableNumber: "103", minimumCents: 150000, status: "met" });
    const later = minimums.rows.find((r) => r.guestName === "Jae-won Park");
    expect(later).toMatchObject({ tableNumber: "103", minimumCents: 350000, flags: ["late_arrival"] });
  });

  it("lists the split check under needs review without crediting it", () => {
    expect(minimums.reviewRows).toHaveLength(1);
    expect(minimums.reviewRows[0]).toMatchObject({ tableNumber: "202", spendCents: 63200 });
    const yuki = minimums.rows.find((r) => r.guestName === "Yuki Tanaka");
    expect(yuki?.spendCents).toBe(202400);
  });

  it("renders text, and CSV with one row per section or table", () => {
    const text = renderNightlyText(nightly);
    expect(text).toContain("25 (89.3%)");
    expect(text).toContain("$59,662.00");
    expect(text).toContain("Chen Wei");
    const csv = renderNightlyCsv(nightly).split("\n");
    expect(csv[0]).toBe("venue,business_date,section,host_station,checks,covers,net_sales_cents,service_charge_cents,total_cents");
    expect(csv).toHaveLength(6);
    const mins = renderMinimumsText(minimums, venue.timezone);
    expect(mins).toContain("104>105");
    expect(mins).toContain("$714.00");
    expect(renderMinimumsCsv(minimums).split("\n")).toHaveLength(29);
  });
});

describe("lobby fixture night (Toast)", () => {
  it("runs the same pipeline through the Toast adapter", async () => {
    const { venue, reservations, checks, matches } = await loadFixtureNight("lobby");
    expect(venue.posAdapter).toBe("toast");
    expect(reservations).toHaveLength(4);
    // 5 orders on the wire, one voided; the split order yields two checks.
    expect(checks).toHaveLength(5);
    const nightly = buildNightlyReport({ venue, businessDate: DATE, reservations, checks, matches });
    expect(nightly.reservations).toMatchObject({ reservations: 4, matched: 3, noShow: 1, possibleSplits: 1 });
    expect(nightly.deposits).toMatchObject({ collectedCents: 50000, appliedCents: 50000 });
    const minimums = buildMinimumsReport({ venue, businessDate: DATE, reservations, checks, matches });
    expect(minimums.summary).toMatchObject({ tables: 4, met: 3, noShow: 1 });
  });

  it("keeps the card surcharge out of net sales and ignores the voided re-run payment", async () => {
    const { checks } = await loadFixtureNight("lobby");
    const byId = new Map(checks.map((c) => [c.id, c]));
    // Table 11: check.amount 2766.58 includes an 80.58 card surcharge; net sales is 2686.00.
    expect(byId.get("c777744e-5174-5607-111c-267295626e57")?.subtotalCents).toBe(268600);
    // Table 3: the card was run twice; only the CAPTURED payment counts.
    const rerun = byId.get("04f6b6b4-a155-5b37-7ddc-c8a73b28d566");
    expect(rerun?.tenders.filter((t) => t.type === "card")).toHaveLength(1);
    // Every check ties out: money taken + tips == total, so nothing is counted twice.
    for (const c of checks) {
      const tendered = c.tenders.reduce((sum, t) => sum + t.amountCents, 0);
      expect(tendered + c.tipCents, c.id).toBe(c.totalCents);
    }
  });
});

describe("report edge cases", () => {
  const venue = testVenue();

  it("effectiveMinimumCents falls back to the venue table and then to 0", () => {
    expect(effectiveMinimumCents(reservation({ tableNumber: "101", minimumCents: null }), venue)).toBe(300000);
    expect(effectiveMinimumCents(reservation({ tableNumber: "101", minimumCents: 12345 }), venue)).toBe(12345);
    expect(effectiveMinimumCents(reservation({ tableNumber: "999", minimumCents: null }), venue)).toBe(0);
  });

  it("handles an empty night without dividing by zero", () => {
    const nightly = buildNightlyReport({ venue, businessDate: DATE, reservations: [], checks: [], matches: [] });
    expect(nightly.reservations.matchedPct).toBe(0);
    expect(nightly.revenue.sections.map((s) => s.section)).toEqual(["Skyline", "Lounge"]);
    expect(renderNightlyCsv(nightly)).toContain("Skyline");
  });

  it("marks a needs_review reservation as unresolved for deposits and minimums", () => {
    const r = reservation({ id: "r", reservedAt: at("20:00"), partySize: 6, depositCents: 25000 });
    const c = check({ id: "c", openedAt: at("22:00"), covers: 20 }); // exact table only: 50
    const matches = matchNight({ reservations: [r], checks: [c], venue });
    const input = { venue, businessDate: DATE, reservations: [r], checks: [c], matches };
    expect(buildNightlyReport(input).deposits.unresolvedCents).toBe(25000);
    expect(buildMinimumsReport(input).rows[0]?.status).toBe("needs_review");
  });

  it("excludes cancelled reservations from minimums and deposits", () => {
    const r = reservation({ status: "cancelled", depositCents: 10000 });
    const input = { venue, businessDate: DATE, reservations: [r], checks: [], matches: [] };
    expect(buildMinimumsReport(input).rows).toHaveLength(0);
    expect(buildNightlyReport(input).deposits.collectedCents).toBe(0);
  });
});

describe("render helpers", () => {
  it("formats money with thousands separators and negatives", () => {
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(5)).toBe("$0.05");
    expect(formatMoney(562800)).toBe("$5,628.00");
    expect(formatMoney(-71400)).toBe("-$714.00");
  });

  it("aligns text table columns and trims trailing spaces", () => {
    const table = renderTextTable(["Name", "Amt"], [["a", "1"], ["longer", "1000"]], ["left", "right"]);
    expect(table).toBe(["Name     Amt", "------  ----", "a          1", "longer  1000"].join("\n"));
  });

  it("quotes CSV cells containing commas or quotes", () => {
    expect(toCsv([{ a: 'he said "hi"', b: "x,y", c: null }])).toBe('a,b,c\n"he said ""hi""","x,y",');
    expect(toCsv([])).toBe("");
  });
});
