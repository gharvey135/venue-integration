import type { Cents, Check, Match, Reservation } from "../domain/models.js";
import { findTable, sectionOf, type VenueConfig } from "../domain/venue.js";

export type MinimumStatus = "met" | "short" | "needs_review" | "no_show" | "unmatched";

export interface MinimumRow {
  section: string;
  tableNumber: string;
  /** Table the party actually sat at, when it differs from the reservation. */
  seatedTable: string | null;
  reservationId: string;
  guestName: string;
  reservedAt: string;
  partySize: number;
  minimumCents: Cents;
  /** Pre-tax, pre-service-charge sales on the matched check. 0 when nothing matched. */
  spendCents: Cents;
  shortfallCents: Cents;
  status: MinimumStatus;
  checkId: string | null;
  matchScore: number;
  flags: string[];
}

export interface ReviewRow {
  checkId: string;
  tableNumber: string;
  openedAt: string;
  spendCents: Cents;
  note: string;
}

export interface MinimumsReport {
  venueId: string;
  businessDate: string;
  rows: MinimumRow[];
  /** Unassigned checks the engine flagged as possible splits; their spend is not credited above. */
  reviewRows: ReviewRow[];
  summary: {
    tables: number;
    met: number;
    short: number;
    noShow: number;
    needsReview: number;
    unmatched: number;
    minimumCents: Cents;
    spendCents: Cents;
    shortfallCents: Cents;
  };
}

export interface ReportInput {
  venue: VenueConfig;
  businessDate: string;
  reservations: Reservation[];
  checks: Check[];
  matches: Match[];
}

/** Minimum that applies to a reservation: TableList's own value, else the venue table default. */
export function effectiveMinimumCents(reservation: Reservation, venue: VenueConfig): Cents {
  if (reservation.minimumCents !== null) return reservation.minimumCents;
  return findTable(venue, reservation.tableNumber)?.minimumCents ?? 0;
}

function sectionOrder(venue: VenueConfig): Map<string, number> {
  const order = new Map<string, number>();
  venue.sections.forEach((s, i) => order.set(s.name, i));
  return order;
}

export function buildMinimumsReport({ venue, businessDate, reservations, checks, matches }: ReportInput): MinimumsReport {
  const checkById = new Map(checks.map((c) => [c.id, c]));
  const matchByReservation = new Map<string, Match>();
  const reviewRows: ReviewRow[] = [];
  for (const m of matches) {
    if (m.reservationId !== null) matchByReservation.set(m.reservationId, m);
    else if (m.checkId !== null && m.flags.includes("possible_split")) {
      const check = checkById.get(m.checkId);
      if (check) {
        reviewRows.push({
          checkId: check.id,
          tableNumber: check.tableNumber ?? "?",
          openedAt: check.openedAt,
          spendCents: check.subtotalCents,
          note: m.reasons[0]?.detail ?? "possible split",
        });
      }
    }
  }

  const rows: MinimumRow[] = [];
  for (const reservation of reservations) {
    if (reservation.status === "cancelled") continue;
    const minimumCents = effectiveMinimumCents(reservation, venue);
    if (minimumCents <= 0) continue;
    const match = matchByReservation.get(reservation.id);
    const check = match?.checkId ? checkById.get(match.checkId) : undefined;
    const spendCents = check ? check.subtotalCents : 0;

    let status: MinimumStatus;
    if (!match || match.status === "no_show") status = "no_show";
    else if (match.status === "unmatched") status = "unmatched";
    else if (match.status === "needs_review") status = "needs_review";
    else status = spendCents >= minimumCents ? "met" : "short";

    rows.push({
      section: sectionOf(venue, reservation.tableNumber),
      tableNumber: reservation.tableNumber,
      seatedTable: check && check.tableNumber !== reservation.tableNumber ? check.tableNumber : null,
      reservationId: reservation.id,
      guestName: reservation.guestName,
      reservedAt: reservation.reservedAt,
      partySize: reservation.partySize,
      minimumCents,
      spendCents,
      shortfallCents: status === "short" ? minimumCents - spendCents : 0,
      status,
      checkId: check?.id ?? null,
      matchScore: match?.score ?? 0,
      flags: match?.flags ?? [],
    });
  }

  const order = sectionOrder(venue);
  rows.sort((a, b) => {
    const sa = order.get(a.section) ?? 999;
    const sb = order.get(b.section) ?? 999;
    if (sa !== sb) return sa - sb;
    if (a.tableNumber !== b.tableNumber) return a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true });
    return a.reservedAt.localeCompare(b.reservedAt);
  });
  reviewRows.sort((a, b) => a.openedAt.localeCompare(b.openedAt));

  const summary = {
    tables: rows.length,
    met: rows.filter((r) => r.status === "met").length,
    short: rows.filter((r) => r.status === "short").length,
    noShow: rows.filter((r) => r.status === "no_show").length,
    needsReview: rows.filter((r) => r.status === "needs_review").length,
    unmatched: rows.filter((r) => r.status === "unmatched").length,
    minimumCents: rows.reduce((s, r) => s + r.minimumCents, 0),
    spendCents: rows.reduce((s, r) => s + r.spendCents, 0),
    shortfallCents: rows.reduce((s, r) => s + r.shortfallCents, 0),
  };

  return { venueId: venue.id, businessDate, rows, reviewRows, summary };
}
