import { describe, expect, it } from "vitest";
import type { Match } from "../src/domain/models.js";
import { matchNight, SCORING, scorePair, summarizeMatches, timeWindowPoints } from "../src/matching/engine.js";
import { at, check, plusMinutes, reservation, testVenue } from "./helpers.js";

const venue = testVenue();

function byReservation(matches: Match[], id: string): Match {
  const m = matches.find((x) => x.reservationId === id);
  if (!m) throw new Error(`no match row for reservation ${id}`);
  return m;
}

function byCheck(matches: Match[], id: string): Match {
  const m = matches.find((x) => x.reservationId === null && x.checkId === id);
  if (!m) throw new Error(`no check-side row for check ${id}`);
  return m;
}

describe("scorePair: individual signals", () => {
  it("awards 50 for the exact table", () => {
    const r = reservation({ tableNumber: "101", partySize: 20 });
    const c = check({ tableNumber: "101", openedAt: at("22:00"), covers: 2 });
    const s = scorePair(reservation({ ...r, reservedAt: at("20:00") }), c, venue);
    expect(s.reasons.map((x) => x.reason)).toEqual(["table_exact"]);
    expect(s.score).toBe(50);
  });

  it("awards 20 for a different table in the same section", () => {
    const r = reservation({ tableNumber: "101", reservedAt: at("20:00"), partySize: 20 });
    const c = check({ tableNumber: "102", openedAt: at("22:00"), covers: 2 });
    const s = scorePair(r, c, venue);
    expect(s.reasons.map((x) => x.reason)).toEqual(["same_section"]);
    expect(s.score).toBe(20);
  });

  it("is not a candidate when the check is in a different section", () => {
    const r = reservation({ tableNumber: "101" });
    const c = check({ tableNumber: "201", openedAt: at("22:00") });
    expect(scorePair(r, c, venue).eligible).toBe(false);
  });

  it("is not a candidate when the check has no table", () => {
    expect(scorePair(reservation(), check({ tableNumber: null }), venue).eligible).toBe(false);
  });

  it("gives full 30 time points at the reserved minute and decays linearly", () => {
    expect(timeWindowPoints(0)).toBe(30);
    expect(timeWindowPoints(45)).toBe(15);
    expect(timeWindowPoints(90)).toBe(0);
    expect(timeWindowPoints(-7.5)).toBe(15);
    expect(timeWindowPoints(-15)).toBe(0);
    expect(timeWindowPoints(91)).toBe(0);
    expect(timeWindowPoints(-16)).toBe(0);
  });

  it("scores the time signal from check open relative to reserved time", () => {
    const r = reservation({ reservedAt: at("22:00"), partySize: 20 });
    const s = scorePair(r, check({ openedAt: at("22:30"), covers: 1 }), venue);
    const time = s.reasons.find((x) => x.reason === "time_window");
    expect(time?.points).toBe(20);
    expect(s.score).toBe(70);
    expect(s.deltaMinutes).toBe(30);
  });

  it("awards 10 when party size is within 2 of covers, and nothing at 3", () => {
    const r = reservation({ reservedAt: at("20:00"), partySize: 6 });
    expect(scorePair(r, check({ openedAt: at("22:00"), covers: 8 }), venue).score).toBe(60);
    expect(scorePair(r, check({ openedAt: at("22:00"), covers: 4 }), venue).score).toBe(60);
    expect(scorePair(r, check({ openedAt: at("22:00"), covers: 9 }), venue).score).toBe(50);
  });

  it("awards 25 when the deposit amount appears as a tender line", () => {
    const r = reservation({ reservedAt: at("20:00"), partySize: 20, depositCents: 50000 });
    const withDeposit = check({
      openedAt: at("22:00"),
      covers: 1,
      tenders: [{ type: "deposit", amountCents: 50000, label: null }, { type: "card", amountCents: 100000, label: null }],
    });
    const without = check({ openedAt: at("22:00"), covers: 1, tenders: [{ type: "card", amountCents: 150000, label: null }] });
    expect(scorePair(r, withDeposit, venue).score).toBe(75);
    expect(scorePair(r, without, venue).score).toBe(50);
  });

  it("does not award deposit points when the reservation has no deposit", () => {
    const r = reservation({ reservedAt: at("20:00"), partySize: 20, depositCents: 0 });
    const c = check({ openedAt: at("22:00"), covers: 1, tenders: [{ type: "deposit", amountCents: 0, label: null }] });
    expect(scorePair(r, c, venue).score).toBe(50);
  });

  it("reaches the maximum of 115 with every signal", () => {
    const r = reservation({ reservedAt: at("22:00"), partySize: 6, depositCents: 25000 });
    const c = check({ openedAt: at("22:00"), covers: 6, tenders: [{ type: "deposit", amountCents: 25000, label: null }] });
    expect(scorePair(r, c, venue).score).toBe(115);
  });

  it("drops candidates outside the eligibility window even on the exact table", () => {
    const r = reservation({ reservedAt: at("22:00") });
    expect(scorePair(r, check({ openedAt: at("20:59") }), venue).eligible).toBe(false);
    expect(scorePair(r, check({ openedAt: at("21:00") }), venue).eligible).toBe(true);
    expect(scorePair(r, check({ openedAt: at("01:00") }), venue).eligible).toBe(true);
    expect(scorePair(r, check({ openedAt: at("01:01") }), venue).eligible).toBe(false);
  });
});

describe("matchNight: thresholds", () => {
  it("marks 60 and above as matched", () => {
    // exact table (50) + party (10) = 60, no time credit.
    const r = reservation({ id: "r", reservedAt: at("20:00"), partySize: 6 });
    const c = check({ id: "c", openedAt: at("22:00"), covers: 6 });
    const m = byReservation(matchNight({ reservations: [r], checks: [c], venue }), "r");
    expect(m.status).toBe("matched");
    expect(m.score).toBe(SCORING.MATCH_THRESHOLD);
    expect(m.checkId).toBe("c");
  });

  it("marks 40 to 59 as needs_review", () => {
    // exact table (50) only.
    const r = reservation({ id: "r", reservedAt: at("20:00"), partySize: 6 });
    const c = check({ id: "c", openedAt: at("22:00"), covers: 20 });
    const m = byReservation(matchNight({ reservations: [r], checks: [c], venue }), "r");
    expect(m.status).toBe("needs_review");
    expect(m.score).toBe(50);
  });

  it("marks below 40 as unmatched and keeps the best candidate's reasons", () => {
    // same section (20) + party (10) = 30.
    const r = reservation({ id: "r", tableNumber: "101", reservedAt: at("20:00"), partySize: 6 });
    const c = check({ id: "c", tableNumber: "102", openedAt: at("22:00"), covers: 6 });
    const matches = matchNight({ reservations: [r], checks: [c], venue });
    const m = byReservation(matches, "r");
    expect(m.status).toBe("unmatched");
    expect(m.checkId).toBeNull();
    expect(m.score).toBe(30);
    expect(m.reasons[0]?.reason).toBe("below_threshold");
    // The check is then a walk-in.
    expect(byCheck(matches, "c").status).toBe("walk_in");
  });

  it("sits exactly on the review threshold at 40", () => {
    // same section (20) + time at 30 min (20) = 40.
    const r = reservation({ id: "r", tableNumber: "101", reservedAt: at("22:00"), partySize: 20 });
    const c = check({ id: "c", tableNumber: "102", openedAt: at("22:30"), covers: 1 });
    const m = byReservation(matchNight({ reservations: [r], checks: [c], venue }), "r");
    expect(m.score).toBe(40);
    expect(m.status).toBe("needs_review");
  });
});

describe("matchNight: assignment", () => {
  it("assigns each check to at most one reservation, highest score first", () => {
    const early = reservation({ id: "early", reservedAt: at("21:00"), partySize: 6 });
    const late = reservation({ id: "late", reservedAt: at("23:30"), partySize: 6 });
    const c = check({ id: "c", openedAt: at("23:35"), covers: 6 });
    const matches = matchNight({ reservations: [early, late], checks: [c], venue });
    expect(byReservation(matches, "late").checkId).toBe("c");
    expect(byReservation(matches, "late").status).toBe("matched");
    // "early" had a candidate (same table, 155 min later) but it went elsewhere.
    const e = byReservation(matches, "early");
    expect(e.status).toBe("no_show");
    expect(e.reasons[0]?.reason).toBe("candidates_assigned_elsewhere");
  });

  it("breaks ties deterministically by reserved time, then ids", () => {
    const a = reservation({ id: "a", reservedAt: at("22:00"), partySize: 6 });
    const b = reservation({ id: "b", reservedAt: at("22:00"), partySize: 6 });
    const c = check({ id: "c", openedAt: at("22:00"), covers: 6 });
    const first = matchNight({ reservations: [a, b], checks: [c], venue });
    const second = matchNight({ reservations: [b, a], checks: [c], venue });
    expect(byReservation(first, "a").checkId).toBe("c");
    expect(byReservation(second, "a").checkId).toBe("c");
    expect(byReservation(second, "b").status).toBe("no_show");
  });

  it("is a pure function: same input, same output", () => {
    const rs = [reservation({ id: "x", reservedAt: at("22:00") }), reservation({ id: "y", tableNumber: "102", reservedAt: at("22:15") })];
    const cs = [check({ id: "p", openedAt: at("22:10") }), check({ id: "q", tableNumber: "102", openedAt: at("22:20") })];
    expect(matchNight({ reservations: rs, checks: cs, venue })).toEqual(matchNight({ reservations: rs, checks: cs, venue }));
  });

  it("ignores cancelled reservations entirely", () => {
    const cancelled = reservation({ id: "x", status: "cancelled" });
    const c = check({ id: "c" });
    const matches = matchNight({ reservations: [cancelled], checks: [c], venue });
    expect(matches.find((m) => m.reservationId === "x")).toBeUndefined();
    expect(byCheck(matches, "c").status).toBe("walk_in");
  });
});

describe("matchNight: flags", () => {
  it("flags no_show when no check exists on the table or in the section near the time", () => {
    const r = reservation({ id: "r", tableNumber: "101", reservedAt: at("22:00") });
    const elsewhere = check({ id: "c", tableNumber: "201", openedAt: at("22:05") });
    const m = byReservation(matchNight({ reservations: [r], checks: [elsewhere], venue }), "r");
    expect(m.status).toBe("no_show");
    expect(m.reasons[0]?.reason).toBe("no_candidate_checks");
    expect(m.checkId).toBeNull();
  });

  it("flags walk_in for a check on a mapped table with no reservation", () => {
    const c = check({ id: "c", tableNumber: "202" });
    const matches = matchNight({ reservations: [], checks: [c], venue });
    expect(byCheck(matches, "c").status).toBe("walk_in");
    expect(byCheck(matches, "c").reasons[0]?.reason).toBe("no_reservation");
  });

  it("does not emit rows for bar tabs or unmapped tables", () => {
    const matches = matchNight({ reservations: [], checks: [check({ tableNumber: null }), check({ tableNumber: "999" })], venue });
    expect(matches).toEqual([]);
  });

  it("flags late_arrival when the check opens more than 30 minutes after the reservation", () => {
    const r = reservation({ id: "r", reservedAt: at("22:00"), partySize: 6, depositCents: 50000 });
    const onTime = check({ id: "a", openedAt: at("22:30"), covers: 6 });
    const late = check({ id: "b", openedAt: at("22:31"), covers: 6 });
    expect(byReservation(matchNight({ reservations: [r], checks: [onTime], venue }), "r").flags).toEqual([]);
    const m = byReservation(matchNight({ reservations: [r], checks: [late], venue }), "r");
    expect(m.flags).toEqual(["late_arrival"]);
    expect(m.arrivalDeltaMinutes).toBe(31);
    expect(m.status).toBe("matched");
  });

  it("matches a moved table within the section and flags table_moved", () => {
    const r = reservation({ id: "r", tableNumber: "101", reservedAt: at("22:00"), partySize: 6, depositCents: 50000 });
    const moved = check({
      id: "c",
      tableNumber: "102",
      openedAt: at("22:04"),
      covers: 6,
      tenders: [{ type: "deposit", amountCents: 50000, label: null }],
    });
    const m = byReservation(matchNight({ reservations: [r], checks: [moved], venue }), "r");
    expect(m.status).toBe("matched");
    expect(m.checkId).toBe("c");
    expect(m.flags).toEqual(["table_moved"]);
    // 20 + 30 * (1 - 4/90) + 10 + 25 = 83.7
    expect(m.score).toBe(83.7);
  });

  it("prefers the exact table over a moved-table candidate with the same signals", () => {
    const r = reservation({ id: "r", tableNumber: "101", reservedAt: at("22:00"), partySize: 6 });
    const exact = check({ id: "exact", tableNumber: "101", openedAt: at("22:05"), covers: 6 });
    const other = check({ id: "other", tableNumber: "102", openedAt: at("22:05"), covers: 6 });
    const matches = matchNight({ reservations: [r], checks: [other, exact], venue });
    expect(byReservation(matches, "r").checkId).toBe("exact");
    expect(byCheck(matches, "other").status).toBe("walk_in");
  });
});

describe("matchNight: split checks", () => {
  it("matches the higher-scoring check and flags the second as a possible split", () => {
    const r = reservation({ id: "r", reservedAt: at("22:00"), partySize: 4, depositCents: 25000 });
    const primary = check({
      id: "primary",
      openedAt: at("22:02"),
      closedAt: at("00:05"),
      covers: 4,
      tenders: [{ type: "deposit", amountCents: 25000, label: null }],
    });
    const second = check({ id: "second", openedAt: at("23:20"), closedAt: at("00:02"), covers: 2 });
    const matches = matchNight({ reservations: [r], checks: [primary, second], venue });
    expect(byReservation(matches, "r").checkId).toBe("primary");
    const split = byCheck(matches, "second");
    expect(split.status).toBe("needs_review");
    expect(split.flags).toEqual(["possible_split"]);
    expect(split.reasons[0]?.reason).toBe("possible_split");
    expect(split.reasons[0]?.detail).toContain("primary");
  });

  it("treats a check that opens long after the matched check closed as a walk-in (table turn)", () => {
    const r = reservation({ id: "r", reservedAt: at("21:00"), partySize: 4 });
    const primary = check({ id: "primary", openedAt: at("21:05"), closedAt: at("22:30"), covers: 4 });
    const turn = check({ id: "turn", openedAt: at("23:45"), closedAt: at("01:00"), covers: 4 });
    const matches = matchNight({ reservations: [r], checks: [primary, turn], venue });
    expect(byReservation(matches, "r").checkId).toBe("primary");
    expect(byCheck(matches, "turn").status).toBe("walk_in");
  });

  it("recognizes a split on the table the party was moved to", () => {
    const r = reservation({ id: "r", tableNumber: "101", reservedAt: at("22:00"), partySize: 6, depositCents: 50000 });
    const moved = check({
      id: "moved", tableNumber: "102", openedAt: at("22:03"), closedAt: at("00:00"), covers: 6,
      tenders: [{ type: "deposit", amountCents: 50000, label: null }],
    });
    const extra = check({ id: "extra", tableNumber: "102", openedAt: plusMinutes(at("22:03"), 40), closedAt: at("23:50"), covers: 6 });
    const matches = matchNight({ reservations: [r], checks: [moved, extra], venue });
    expect(byReservation(matches, "r").checkId).toBe("moved");
    expect(byCheck(matches, "extra").flags).toEqual(["possible_split"]);
  });
});

describe("matchNight: business date boundary", () => {
  it("matches a 12:30am reservation to a 12:36am check on the same business date", () => {
    const r = reservation({ id: "r", reservedAt: at("00:30"), businessDate: "2026-09-04", partySize: 10, depositCents: 100000 });
    const c = check({
      id: "c", openedAt: at("00:36"), businessDate: "2026-09-04", covers: 10,
      tenders: [{ type: "deposit", amountCents: 100000, label: null }],
    });
    const m = byReservation(matchNight({ reservations: [r], checks: [c], venue }), "r");
    expect(m.status).toBe("matched");
    expect(m.arrivalDeltaMinutes).toBe(6);
    expect(m.score).toBe(113);
  });
});

describe("summarizeMatches", () => {
  it("counts reservation-side and check-side outcomes separately", () => {
    const rs = [
      reservation({ id: "a", reservedAt: at("22:00"), partySize: 6, depositCents: 50000 }),
      reservation({ id: "b", tableNumber: "201", reservedAt: at("22:00") }),
    ];
    const cs = [
      check({ id: "a1", openedAt: at("22:40"), covers: 6, tenders: [{ type: "deposit", amountCents: 50000, label: null }] }),
      check({ id: "w", tableNumber: "102", openedAt: at("20:00"), covers: 2 }),
    ];
    const s = summarizeMatches(matchNight({ reservations: rs, checks: cs, venue }));
    expect(s).toEqual({
      reservations: 2, matched: 1, needsReview: 0, unmatched: 0, noShow: 1,
      lateArrivals: 1, tableMoves: 0, walkIns: 1, possibleSplits: 0,
    });
  });
});
