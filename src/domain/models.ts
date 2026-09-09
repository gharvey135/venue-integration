/**
 * Domain model shared by every layer. Sources normalize into these shapes,
 * the store persists them, the matcher and reports consume them.
 *
 * Money is always integer cents. Timestamps are ISO 8601 strings with an
 * explicit offset or Z. A business date is a venue-local calendar date string
 * (YYYY-MM-DD) that covers 6:00pm through 5:59am the following morning.
 */

export type Cents = number;
export type BusinessDate = string;
export type PosSource = "union" | "toast";

export type ReservationStatus =
  | "confirmed"
  | "seated"
  | "completed"
  | "cancelled"
  | "no_show";

export interface Reservation {
  /** TableList reservation id (natural key together with venueId). */
  id: string;
  venueId: string;
  businessDate: BusinessDate;
  tableNumber: string;
  guestName: string;
  partySize: number;
  /** Reserved arrival time, ISO 8601 with offset. */
  reservedAt: string;
  depositCents: Cents;
  /** Bottle-service minimum from TableList; null means "use the venue table default". */
  minimumCents: Cents | null;
  status: ReservationStatus;
  /** Host or promoter who booked the table, if known. */
  hostName: string | null;
  /** Raw source payload, stored verbatim for audit and re-normalization. */
  raw: unknown;
}

export interface CheckItem {
  name: string;
  quantity: number;
  unitPriceCents: Cents;
  totalCents: Cents;
  category: string | null;
}

export type TenderType = "deposit" | "card" | "cash" | "comp" | "other";

export interface Tender {
  type: TenderType;
  amountCents: Cents;
  label: string | null;
}

export interface Check {
  /** POS check id (natural key together with venueId). */
  id: string;
  venueId: string;
  source: PosSource;
  businessDate: BusinessDate;
  /** Null for bar tabs and anything not seated at a numbered table. */
  tableNumber: string | null;
  openedAt: string;
  closedAt: string;
  covers: number;
  /** Net sales: pre-tax, pre-service-charge, after discounts. This is what counts toward a minimum. */
  subtotalCents: Cents;
  taxCents: Cents;
  serviceChargeCents: Cents;
  tipCents: Cents;
  totalCents: Cents;
  serverName: string | null;
  items: CheckItem[];
  tenders: Tender[];
  raw: unknown;
}

export type MatchStatus =
  | "matched"
  | "needs_review"
  | "unmatched"
  | "no_show"
  | "walk_in";

export type MatchReason =
  | "table_exact"
  | "same_section"
  | "time_window"
  | "party_size"
  | "deposit_tender"
  | "possible_split"
  | "no_candidate_checks"
  | "candidates_assigned_elsewhere"
  | "below_threshold"
  | "no_reservation";

export type MatchFlag = "late_arrival" | "table_moved" | "possible_split";

export interface ScoredReason {
  reason: MatchReason;
  points: number;
  detail: string;
}

export interface Match {
  reservationId: string | null;
  checkId: string | null;
  status: MatchStatus;
  /** Rounded to one decimal. 0 for no_show and walk_in rows. */
  score: number;
  reasons: ScoredReason[];
  flags: MatchFlag[];
  /** Minutes from reserved time to check open time; null when there is no pair. */
  arrivalDeltaMinutes: number | null;
}

/* ------------------------------------------------------------------ */
/* Business date helpers                                                */
/* ------------------------------------------------------------------ */

/** Local hour at which a new business day starts. A 1:30am check belongs to the prior calendar day. */
export const BUSINESS_DAY_START_HOUR = 6;

const BUSINESS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isBusinessDate(value: string): value is BusinessDate {
  if (!BUSINESS_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

export function assertBusinessDate(value: string): BusinessDate {
  if (!isBusinessDate(value)) {
    throw new Error(`Invalid business date "${value}", expected YYYY-MM-DD`);
  }
  return value;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = partsFormatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    partsFormatterCache.set(timeZone, f);
  }
  return f;
}

/** Wall-clock parts of an instant in the given IANA time zone. */
export function localParts(iso: string, timeZone: string): LocalParts {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid timestamp "${iso}"`);
  const out: Partial<LocalParts> = {};
  for (const part of partsFormatter(timeZone).formatToParts(date)) {
    if (part.type === "year") out.year = Number(part.value);
    else if (part.type === "month") out.month = Number(part.value);
    else if (part.type === "day") out.day = Number(part.value);
    else if (part.type === "hour") out.hour = Number(part.value);
    else if (part.type === "minute") out.minute = Number(part.value);
  }
  return out as LocalParts;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Shift a YYYY-MM-DD string by whole days (calendar arithmetic, no time zone involved). */
export function shiftDate(date: BusinessDate, days: number): BusinessDate {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

/**
 * The business date an instant belongs to. Anything before 6:00am venue-local
 * time is attributed to the previous calendar day.
 */
export function businessDateOf(iso: string, timeZone: string): BusinessDate {
  const p = localParts(iso, timeZone);
  const calendarDate = `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
  return p.hour < BUSINESS_DAY_START_HOUR ? shiftDate(calendarDate, -1) : calendarDate;
}

/** Signed minutes from `fromIso` to `toIso`. Positive when `toIso` is later. */
export function minutesBetween(fromIso: string, toIso: string): number {
  const a = new Date(fromIso).getTime();
  const b = new Date(toIso).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) throw new Error(`Invalid timestamp in minutesBetween(${fromIso}, ${toIso})`);
  return (b - a) / 60_000;
}
