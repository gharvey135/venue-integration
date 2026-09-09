import type { Cents } from "../domain/models.js";
import { hostStationOf, sectionOf } from "../domain/venue.js";
import { summarizeMatches, type MatchSummary } from "../matching/engine.js";
import type { ReportInput } from "./tableMinimums.js";

export interface SectionRevenue {
  section: string;
  hostStation: string;
  checks: number;
  covers: number;
  subtotalCents: Cents;
  serviceChargeCents: Cents;
  totalCents: Cents;
}

export interface DepositLine {
  reservationId: string;
  guestName: string;
  tableNumber: string;
  depositCents: Cents;
  outcome: "applied" | "not_applied" | "forfeited" | "unresolved";
  checkId: string | null;
}

export interface NightlyReport {
  venueId: string;
  venueName: string;
  businessDate: string;
  reservations: MatchSummary & { matchedPct: number; noShowPct: number };
  checks: {
    total: number;
    covers: number;
    onMappedTables: number;
    unmapped: number;
  };
  revenue: {
    sections: SectionRevenue[];
    subtotalCents: Cents;
    taxCents: Cents;
    serviceChargeCents: Cents;
    tipCents: Cents;
    totalCents: Cents;
  };
  deposits: {
    /** Sum of deposits on every active reservation for the night. */
    collectedCents: Cents;
    /** Deposits that show up as a tender on the matched check. */
    appliedCents: Cents;
    /** Guest showed and was matched, but the check has no deposit tender: likely charged twice or deposit never applied. */
    notAppliedCents: Cents;
    /** No-show with a deposit on file. */
    forfeitedCents: Cents;
    /** Unmatched or needs-review reservations with a deposit; resolve the match first. */
    unresolvedCents: Cents;
    lines: DepositLine[];
  };
}

function pct(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10;
}

export function buildNightlyReport({ venue, businessDate, reservations, checks, matches }: ReportInput): NightlyReport {
  const summary = summarizeMatches(matches);
  const checkById = new Map(checks.map((c) => [c.id, c]));

  // Revenue by section, walk-ins and bar tabs included: it is the night's sales, not just reservations.
  const sectionMap = new Map<string, SectionRevenue>();
  for (const s of venue.sections) {
    sectionMap.set(s.name, { section: s.name, hostStation: s.hostStation, checks: 0, covers: 0, subtotalCents: 0, serviceChargeCents: 0, totalCents: 0 });
  }
  let onMappedTables = 0;
  for (const check of checks) {
    const section = sectionOf(venue, check.tableNumber);
    if (section !== venue.unmappedSection) onMappedTables += 1;
    let row = sectionMap.get(section);
    if (!row) {
      row = { section, hostStation: hostStationOf(venue, check.tableNumber), checks: 0, covers: 0, subtotalCents: 0, serviceChargeCents: 0, totalCents: 0 };
      sectionMap.set(section, row);
    }
    row.checks += 1;
    row.covers += check.covers;
    row.subtotalCents += check.subtotalCents;
    row.serviceChargeCents += check.serviceChargeCents;
    row.totalCents += check.totalCents;
  }

  const lines: DepositLine[] = [];
  const active = reservations.filter((r) => r.status !== "cancelled");
  const matchByReservation = new Map(matches.filter((m) => m.reservationId !== null).map((m) => [m.reservationId as string, m]));
  for (const r of active) {
    if (r.depositCents <= 0) continue;
    const match = matchByReservation.get(r.id);
    const check = match?.checkId ? checkById.get(match.checkId) : undefined;
    let outcome: DepositLine["outcome"];
    if (!match || match.status === "no_show") outcome = "forfeited";
    else if (match.status === "matched" && check) {
      outcome = check.tenders.some((t) => t.amountCents === r.depositCents) ? "applied" : "not_applied";
    } else outcome = "unresolved";
    lines.push({ reservationId: r.id, guestName: r.guestName, tableNumber: r.tableNumber, depositCents: r.depositCents, outcome, checkId: check?.id ?? null });
  }
  const sum = (outcome: DepositLine["outcome"]): Cents => lines.filter((l) => l.outcome === outcome).reduce((s, l) => s + l.depositCents, 0);

  return {
    venueId: venue.id,
    venueName: venue.name,
    businessDate,
    reservations: {
      ...summary,
      matchedPct: pct(summary.matched, summary.reservations),
      noShowPct: pct(summary.noShow, summary.reservations),
    },
    checks: {
      total: checks.length,
      covers: checks.reduce((s, c) => s + c.covers, 0),
      onMappedTables,
      unmapped: checks.length - onMappedTables,
    },
    revenue: {
      sections: [...sectionMap.values()],
      subtotalCents: checks.reduce((s, c) => s + c.subtotalCents, 0),
      taxCents: checks.reduce((s, c) => s + c.taxCents, 0),
      serviceChargeCents: checks.reduce((s, c) => s + c.serviceChargeCents, 0),
      tipCents: checks.reduce((s, c) => s + c.tipCents, 0),
      totalCents: checks.reduce((s, c) => s + c.totalCents, 0),
    },
    deposits: {
      collectedCents: lines.reduce((s, l) => s + l.depositCents, 0),
      appliedCents: sum("applied"),
      notAppliedCents: sum("not_applied"),
      forfeitedCents: sum("forfeited"),
      unresolvedCents: sum("unresolved"),
      lines,
    },
  };
}
