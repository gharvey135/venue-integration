import { businessDateOf, type Reservation, type ReservationStatus } from "../../domain/models.js";
import type { VenueConfig } from "../../domain/venue.js";
import type { TableListReservation, TableListStatus } from "./types.js";

export class NormalizeError extends Error {
  override name = "NormalizeError";
}

const STATUS_MAP: Record<TableListStatus, ReservationStatus> = {
  confirmed: "confirmed",
  pending: "confirmed",
  seated: "seated",
  completed: "completed",
  cancelled: "cancelled",
  no_show: "no_show",
};

export function dollarsToCents(amount: number): number {
  if (!Number.isFinite(amount)) throw new NormalizeError(`Invalid money amount ${String(amount)}`);
  return Math.round(amount * 100);
}

/**
 * Raw TableList reservation to the domain Reservation. The business date is
 * derived from the arrival time in the venue's time zone rather than trusted
 * from the `date` field, so a 12:30am booking lands on the right night even
 * if the booking tool labeled it with the calendar date.
 */
export function normalizeReservation(raw: TableListReservation, venue: VenueConfig): Reservation {
  if (!raw.id) throw new NormalizeError("TableList reservation is missing id");
  if (!raw.table || !raw.table.number) throw new NormalizeError(`TableList reservation ${raw.id} has no table`);
  if (!raw.arrival_at) throw new NormalizeError(`TableList reservation ${raw.id} has no arrival_at`);

  const status = STATUS_MAP[raw.status];
  if (!status) throw new NormalizeError(`TableList reservation ${raw.id} has unknown status "${String(raw.status)}"`);

  const deposit = raw.deposit && raw.deposit.status !== "refunded" ? dollarsToCents(raw.deposit.amount) : 0;

  return {
    id: raw.id,
    venueId: venue.id,
    businessDate: businessDateOf(raw.arrival_at, venue.timezone),
    tableNumber: String(raw.table.number),
    guestName: `${raw.guest.first_name} ${raw.guest.last_name}`.trim(),
    partySize: raw.party_size,
    reservedAt: raw.arrival_at,
    depositCents: deposit,
    minimumCents: raw.minimum_spend === null || raw.minimum_spend === undefined ? null : dollarsToCents(raw.minimum_spend),
    status,
    hostName: raw.booked_by?.name ?? null,
    raw,
  };
}
