/**
 * Deterministic scoring matcher: reservations to POS checks for one night.
 *
 * Candidates for a reservation are checks on the same business date seated
 * at the reservation's table, or at another table in the same section (tables
 * get moved), whose open time falls inside an eligibility window around the
 * reserved time. Each candidate pair is scored on four independent signals,
 * pairs are assigned greedily by score, and every outcome carries the reasons
 * that produced it. No randomness, no wall clock: same input, same output.
 */

import { minutesBetween, type Check, type Match, type MatchFlag, type Reservation, type ScoredReason } from "../domain/models.js";
import { findTable, sameSection, type VenueConfig } from "../domain/venue.js";

export const SCORING = {
  /** Check is on the reserved table. */
  TABLE_EXACT: 50,
  /** Check is on a different table in the same section. */
  SAME_SECTION: 20,
  /** Full credit when the check opens exactly on time; decays linearly to 0 at the window edges. */
  TIME_MAX: 30,
  TIME_EARLY_MIN: -15,
  TIME_LATE_MIN: 90,
  /** Party size within this many covers of the check. */
  PARTY: 10,
  PARTY_TOLERANCE: 2,
  /** Reservation deposit appears as a tender line on the check. */
  DEPOSIT: 25,
  /** Checks opening outside this window around the reserved time are not candidates at all. */
  ELIGIBLE_EARLY_MIN: -60,
  ELIGIBLE_LATE_MIN: 180,
  MATCH_THRESHOLD: 60,
  REVIEW_THRESHOLD: 40,
  LATE_ARRIVAL_MIN: 30,
  /** A second check counts as a possible split when it opens within this many minutes of the matched check's life. */
  SPLIT_GRACE_MIN: 30,
} as const;

export interface PairScore {
  score: number;
  reasons: ScoredReason[];
  deltaMinutes: number;
  /** False when the check is not a candidate for this reservation at all. */
  eligible: boolean;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Points for the arrival signal, given minutes between reserved time and check open. */
export function timeWindowPoints(deltaMinutes: number): number {
  if (deltaMinutes < SCORING.TIME_EARLY_MIN || deltaMinutes > SCORING.TIME_LATE_MIN) return 0;
  if (deltaMinutes < 0) return SCORING.TIME_MAX * (1 - deltaMinutes / SCORING.TIME_EARLY_MIN);
  return SCORING.TIME_MAX * (1 - deltaMinutes / SCORING.TIME_LATE_MIN);
}

/** Score one reservation against one check. Pure; exported for tests and for explaining a match. */
export function scorePair(reservation: Reservation, check: Check, venue: VenueConfig): PairScore {
  const deltaMinutes = minutesBetween(reservation.reservedAt, check.openedAt);
  const reasons: ScoredReason[] = [];
  const onTable = check.tableNumber !== null && check.tableNumber === reservation.tableNumber;
  const inSection = !onTable && sameSection(venue, reservation.tableNumber, check.tableNumber);
  const inEligibleWindow = deltaMinutes >= SCORING.ELIGIBLE_EARLY_MIN && deltaMinutes <= SCORING.ELIGIBLE_LATE_MIN;
  const eligible = (onTable || inSection) && inEligibleWindow;
  if (!eligible) return { score: 0, reasons, deltaMinutes, eligible: false };

  if (onTable) {
    reasons.push({ reason: "table_exact", points: SCORING.TABLE_EXACT, detail: `check on reserved table ${reservation.tableNumber}` });
  } else {
    reasons.push({
      reason: "same_section",
      points: SCORING.SAME_SECTION,
      detail: `check on table ${check.tableNumber ?? "?"}, same section as reserved table ${reservation.tableNumber}`,
    });
  }

  const timePoints = round1(timeWindowPoints(deltaMinutes));
  if (timePoints > 0) {
    reasons.push({ reason: "time_window", points: timePoints, detail: `check opened ${Math.round(deltaMinutes)} min from reserved time` });
  }

  if (Math.abs(reservation.partySize - check.covers) <= SCORING.PARTY_TOLERANCE) {
    reasons.push({ reason: "party_size", points: SCORING.PARTY, detail: `party ${reservation.partySize} vs ${check.covers} covers` });
  }

  if (reservation.depositCents > 0) {
    const tender = check.tenders.find((t) => t.amountCents === reservation.depositCents);
    if (tender) {
      reasons.push({ reason: "deposit_tender", points: SCORING.DEPOSIT, detail: `deposit ${reservation.depositCents} cents found as ${tender.type} tender` });
    }
  }

  const score = round1(reasons.reduce((sum, r) => sum + r.points, 0));
  return { score, reasons, deltaMinutes, eligible: true };
}

interface Pair {
  reservation: Reservation;
  check: Check;
  scored: PairScore;
}

function comparePairs(a: Pair, b: Pair): number {
  if (b.scored.score !== a.scored.score) return b.scored.score - a.scored.score;
  if (a.reservation.reservedAt !== b.reservation.reservedAt) return a.reservation.reservedAt < b.reservation.reservedAt ? -1 : 1;
  if (a.reservation.id !== b.reservation.id) return a.reservation.id < b.reservation.id ? -1 : 1;
  return a.check.id < b.check.id ? -1 : a.check.id > b.check.id ? 1 : 0;
}

function isActive(reservation: Reservation): boolean {
  return reservation.status !== "cancelled";
}

export interface MatchInput {
  reservations: Reservation[];
  checks: Check[];
  venue: VenueConfig;
}

export function matchNight({ reservations, checks, venue }: MatchInput): Match[] {
  const active = reservations.filter(isActive);
  const tableChecks = checks.filter((c) => c.tableNumber !== null);

  // 1. Score every eligible pair.
  const pairs: Pair[] = [];
  const candidatesByReservation = new Map<string, Pair[]>();
  for (const reservation of active) {
    const list: Pair[] = [];
    for (const check of tableChecks) {
      const scored = scorePair(reservation, check, venue);
      if (!scored.eligible) continue;
      const pair = { reservation, check, scored };
      list.push(pair);
      pairs.push(pair);
    }
    candidatesByReservation.set(reservation.id, list);
  }

  // 2. Greedy assignment by score, stable tie-break, one check per reservation and vice versa.
  pairs.sort(comparePairs);
  const assignedReservation = new Map<string, Pair>();
  const assignedCheck = new Map<string, Pair>();
  for (const pair of pairs) {
    if (pair.scored.score < SCORING.REVIEW_THRESHOLD) break;
    if (assignedReservation.has(pair.reservation.id) || assignedCheck.has(pair.check.id)) continue;
    assignedReservation.set(pair.reservation.id, pair);
    assignedCheck.set(pair.check.id, pair);
  }

  const matches: Match[] = [];

  // 3. One row per active reservation.
  for (const reservation of active) {
    const pair = assignedReservation.get(reservation.id);
    if (pair) {
      const flags: MatchFlag[] = [];
      if (pair.scored.deltaMinutes > SCORING.LATE_ARRIVAL_MIN) flags.push("late_arrival");
      if (pair.check.tableNumber !== reservation.tableNumber) flags.push("table_moved");
      matches.push({
        reservationId: reservation.id,
        checkId: pair.check.id,
        status: pair.scored.score >= SCORING.MATCH_THRESHOLD ? "matched" : "needs_review",
        score: pair.scored.score,
        reasons: pair.scored.reasons,
        flags,
        arrivalDeltaMinutes: round1(pair.scored.deltaMinutes),
      });
      continue;
    }

    const candidates = candidatesByReservation.get(reservation.id) ?? [];
    const available = candidates.filter((p) => !assignedCheck.has(p.check.id));
    if (candidates.length === 0) {
      matches.push({
        reservationId: reservation.id,
        checkId: null,
        status: "no_show",
        score: 0,
        reasons: [{ reason: "no_candidate_checks", points: 0, detail: `no check on table ${reservation.tableNumber} or its section near the reserved time` }],
        flags: [],
        arrivalDeltaMinutes: null,
      });
    } else if (available.length === 0) {
      matches.push({
        reservationId: reservation.id,
        checkId: null,
        status: "no_show",
        score: 0,
        reasons: [
          {
            reason: "candidates_assigned_elsewhere",
            points: 0,
            detail: `${candidates.length} candidate check(s) all matched other reservations with higher confidence`,
          },
        ],
        flags: [],
        arrivalDeltaMinutes: null,
      });
    } else {
      const best = [...available].sort(comparePairs)[0] as Pair;
      matches.push({
        reservationId: reservation.id,
        checkId: null,
        status: "unmatched",
        score: best.scored.score,
        reasons: [
          { reason: "below_threshold", points: 0, detail: `best candidate ${best.check.id} scored ${best.scored.score}, below ${SCORING.REVIEW_THRESHOLD}` },
          ...best.scored.reasons,
        ],
        flags: [],
        arrivalDeltaMinutes: null,
      });
    }
  }

  // 4. One row per unassigned check on a mapped table: a split of a matched reservation, or a walk-in.
  const pairsByCheck = new Map<string, Pair[]>();
  for (const pair of pairs) {
    const list = pairsByCheck.get(pair.check.id) ?? [];
    list.push(pair);
    pairsByCheck.set(pair.check.id, list);
  }
  for (const check of tableChecks) {
    if (assignedCheck.has(check.id)) continue;
    if (findTable(venue, check.tableNumber) === undefined) continue;

    const best = (pairsByCheck.get(check.id) ?? [])
      .filter((p) => p.scored.score >= SCORING.REVIEW_THRESHOLD)
      .sort(comparePairs)[0];
    const sibling = best ? assignedReservation.get(best.reservation.id) : undefined;
    if (best && sibling && looksLikeSplit(check, best.reservation, sibling.check)) {
      matches.push({
        reservationId: null,
        checkId: check.id,
        status: "needs_review",
        score: best.scored.score,
        reasons: [
          {
            reason: "possible_split",
            points: 0,
            detail: `opened while check ${sibling.check.id} (matched to reservation ${best.reservation.id}, ${best.reservation.guestName}) was on the same table`,
          },
          ...best.scored.reasons,
        ],
        flags: ["possible_split"],
        arrivalDeltaMinutes: round1(best.scored.deltaMinutes),
      });
      continue;
    }

    matches.push({
      reservationId: null,
      checkId: check.id,
      status: "walk_in",
      score: 0,
      reasons: [
        {
          reason: "no_reservation",
          points: 0,
          detail: best
            ? `closest reservation ${best.reservation.id} scored ${best.scored.score} but is matched to a different check`
            : `no reservation scored ${SCORING.REVIEW_THRESHOLD} or more for table ${check.tableNumber ?? "?"}`,
        },
      ],
      flags: [],
      arrivalDeltaMinutes: null,
    });
  }

  return matches;
}

/**
 * A leftover check is a possible split of a matched reservation when it sits
 * on that reservation's table (or the table its party was moved to) and
 * opened while the matched check was open, give or take a grace period.
 * A check on the same table hours later is a table turn, not a split.
 */
function looksLikeSplit(check: Check, reservation: Reservation, matchedCheck: Check): boolean {
  const sameTable = check.tableNumber === matchedCheck.tableNumber || check.tableNumber === reservation.tableNumber;
  if (!sameTable) return false;
  const fromOpen = minutesBetween(matchedCheck.openedAt, check.openedAt);
  const fromClose = minutesBetween(matchedCheck.closedAt, check.openedAt);
  return fromOpen >= -SCORING.SPLIT_GRACE_MIN && fromClose <= SCORING.SPLIT_GRACE_MIN;
}

export interface MatchSummary {
  reservations: number;
  matched: number;
  needsReview: number;
  unmatched: number;
  noShow: number;
  lateArrivals: number;
  tableMoves: number;
  walkIns: number;
  possibleSplits: number;
}

export function summarizeMatches(matches: Match[]): MatchSummary {
  const s: MatchSummary = {
    reservations: 0, matched: 0, needsReview: 0, unmatched: 0, noShow: 0,
    lateArrivals: 0, tableMoves: 0, walkIns: 0, possibleSplits: 0,
  };
  for (const m of matches) {
    if (m.reservationId !== null) {
      s.reservations += 1;
      if (m.status === "matched") s.matched += 1;
      else if (m.status === "needs_review") s.needsReview += 1;
      else if (m.status === "unmatched") s.unmatched += 1;
      else if (m.status === "no_show") s.noShow += 1;
      if (m.flags.includes("late_arrival")) s.lateArrivals += 1;
      if (m.flags.includes("table_moved")) s.tableMoves += 1;
    } else {
      if (m.status === "walk_in") s.walkIns += 1;
      if (m.flags.includes("possible_split")) s.possibleSplits += 1;
    }
  }
  return s;
}
