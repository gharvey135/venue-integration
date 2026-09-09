import { localParts, type Cents } from "../domain/models.js";
import type { NightlyReport } from "./nightly.js";
import type { MinimumsReport } from "./tableMinimums.js";

export type OutputFormat = "text" | "json" | "csv";

export function formatMoney(cents: Cents): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString("en-US");
  const rest = String(abs % 100).padStart(2, "0");
  return `${sign}$${dollars}.${rest}`;
}

export function formatPct(value: number): string {
  return `${value.toFixed(1)}%`;
}

/** HH:MM in the venue's time zone. */
export function formatLocalTime(iso: string, timeZone: string): string {
  const p = localParts(iso, timeZone);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export type Align = "left" | "right";

/** Fixed-width text table with a header rule. Numbers usually read better right-aligned. */
export function renderTextTable(headers: string[], rows: string[][], align: Align[] = []): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const fmt = (cells: string[]): string =>
    cells
      .map((cell, i) => {
        const w = widths[i] ?? 0;
        return (align[i] ?? "left") === "right" ? cell.padStart(w) : cell.padEnd(w);
      })
      .join("  ")
      .trimEnd();
  const rule = widths.map((w) => "-".repeat(w)).join("  ");
  return [fmt(headers), rule, ...rows.map(fmt)].join("\n");
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCsv(rows: Array<Record<string, unknown>>, columns?: string[]): string {
  if (rows.length === 0) return "";
  const cols = columns ?? Object.keys(rows[0] as Record<string, unknown>);
  const lines = [cols.join(",")];
  for (const row of rows) lines.push(cols.map((c) => csvCell(row[c])).join(","));
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Nightly                                                              */
/* ------------------------------------------------------------------ */

export function renderNightlyText(report: NightlyReport): string {
  const r = report.reservations;
  const d = report.deposits;
  const out: string[] = [];
  out.push(`NIGHTLY REPORT  ${report.venueName} (${report.venueId})  business date ${report.businessDate}`);
  out.push("");
  out.push(
    renderTextTable(
      ["Reservations", "Matched", "Review", "Unmatched", "No-show", "Late", "Moved", "Walk-ins", "Splits"],
      [[
        String(r.reservations),
        `${r.matched} (${formatPct(r.matchedPct)})`,
        String(r.needsReview),
        String(r.unmatched),
        `${r.noShow} (${formatPct(r.noShowPct)})`,
        String(r.lateArrivals),
        String(r.tableMoves),
        String(r.walkIns),
        String(r.possibleSplits),
      ]],
      ["right", "right", "right", "right", "right", "right", "right", "right", "right"],
    ),
  );
  out.push("");
  out.push(`Checks: ${report.checks.total} closed, ${report.checks.covers} covers (${report.checks.onMappedTables} on mapped tables, ${report.checks.unmapped} bar/unmapped)`);
  out.push("");
  out.push("Revenue by section");
  out.push(
    renderTextTable(
      ["Section", "Host station", "Checks", "Covers", "Net sales", "Svc charge", "Total"],
      [
        ...report.revenue.sections.map((s) => [
          s.section, s.hostStation, String(s.checks), String(s.covers),
          formatMoney(s.subtotalCents), formatMoney(s.serviceChargeCents), formatMoney(s.totalCents),
        ]),
        ["TOTAL", "", String(report.checks.total), String(report.checks.covers),
          formatMoney(report.revenue.subtotalCents), formatMoney(report.revenue.serviceChargeCents), formatMoney(report.revenue.totalCents)],
      ],
      ["left", "left", "right", "right", "right", "right", "right"],
    ),
  );
  out.push("");
  out.push("Deposits");
  out.push(
    renderTextTable(
      ["Collected", "Applied on check", "Not applied", "Forfeited (no-show)", "Unresolved"],
      [[formatMoney(d.collectedCents), formatMoney(d.appliedCents), formatMoney(d.notAppliedCents), formatMoney(d.forfeitedCents), formatMoney(d.unresolvedCents)]],
      ["right", "right", "right", "right", "right"],
    ),
  );
  const attention = d.lines.filter((l) => l.outcome !== "applied");
  if (attention.length > 0) {
    out.push("");
    out.push(
      renderTextTable(
        ["Deposit", "Table", "Guest", "Outcome", "Check"],
        attention.map((l) => [formatMoney(l.depositCents), l.tableNumber, l.guestName, l.outcome, l.checkId ?? "-"]),
        ["right", "left", "left", "left", "left"],
      ),
    );
  }
  return out.join("\n");
}

export function renderNightlyCsv(report: NightlyReport): string {
  return toCsv(
    report.revenue.sections.map((s) => ({
      venue: report.venueId,
      business_date: report.businessDate,
      section: s.section,
      host_station: s.hostStation,
      checks: s.checks,
      covers: s.covers,
      net_sales_cents: s.subtotalCents,
      service_charge_cents: s.serviceChargeCents,
      total_cents: s.totalCents,
    })),
  );
}

/* ------------------------------------------------------------------ */
/* Minimums                                                             */
/* ------------------------------------------------------------------ */

export function renderMinimumsText(report: MinimumsReport, timeZone: string): string {
  const out: string[] = [];
  out.push(`TABLE MINIMUMS  ${report.venueId}  business date ${report.businessDate}`);
  out.push("");
  out.push(
    renderTextTable(
      ["Section", "Table", "Time", "Guest", "Party", "Minimum", "Spend", "Shortfall", "Status", "Flags"],
      report.rows.map((r) => [
        r.section,
        r.seatedTable ? `${r.tableNumber}>${r.seatedTable}` : r.tableNumber,
        formatLocalTime(r.reservedAt, timeZone),
        r.guestName,
        String(r.partySize),
        formatMoney(r.minimumCents),
        r.checkId ? formatMoney(r.spendCents) : "-",
        r.shortfallCents > 0 ? formatMoney(r.shortfallCents) : "",
        r.status,
        r.flags.join(","),
      ]),
      ["left", "left", "left", "left", "right", "right", "right", "right", "left", "left"],
    ),
  );
  const s = report.summary;
  out.push("");
  out.push(
    `${s.tables} reserved tables: ${s.met} met, ${s.short} short (${formatMoney(s.shortfallCents)} total shortfall), ` +
      `${s.noShow} no-show, ${s.needsReview} needs review, ${s.unmatched} unmatched. ` +
      `Minimums ${formatMoney(s.minimumCents)}, spend ${formatMoney(s.spendCents)}.`,
  );
  if (report.reviewRows.length > 0) {
    out.push("");
    out.push("Needs review (spend not credited above)");
    out.push(
      renderTextTable(
        ["Check", "Table", "Opened", "Spend", "Note"],
        report.reviewRows.map((r) => [r.checkId, r.tableNumber, formatLocalTime(r.openedAt, timeZone), formatMoney(r.spendCents), r.note]),
        ["left", "left", "left", "right", "left"],
      ),
    );
  }
  return out.join("\n");
}

export function renderMinimumsCsv(report: MinimumsReport): string {
  return toCsv(
    report.rows.map((r) => ({
      venue: report.venueId,
      business_date: report.businessDate,
      section: r.section,
      table: r.tableNumber,
      seated_table: r.seatedTable ?? r.tableNumber,
      reservation_id: r.reservationId,
      guest: r.guestName,
      reserved_at: r.reservedAt,
      party: r.partySize,
      minimum_cents: r.minimumCents,
      spend_cents: r.spendCents,
      shortfall_cents: r.shortfallCents,
      status: r.status,
      check_id: r.checkId ?? "",
      match_score: r.matchScore,
      flags: r.flags.join("|"),
    })),
  );
}

export function renderNightly(report: NightlyReport, format: OutputFormat): string {
  if (format === "json") return JSON.stringify(report, null, 2);
  if (format === "csv") return renderNightlyCsv(report);
  return renderNightlyText(report);
}

export function renderMinimums(report: MinimumsReport, format: OutputFormat, timeZone: string): string {
  if (format === "json") return JSON.stringify(report, null, 2);
  if (format === "csv") return renderMinimumsCsv(report);
  return renderMinimumsText(report, timeZone);
}
