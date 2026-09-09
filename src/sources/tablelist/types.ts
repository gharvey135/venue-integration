/**
 * Raw TableList API shapes as returned by GET /v1/reservations.
 * Only the fields this service reads are typed; everything else rides along
 * in the stored raw payload.
 */

export interface TableListGuest {
  first_name: string;
  last_name: string;
  email?: string | null;
  phone?: string | null;
}

export interface TableListTable {
  id: string;
  number: string;
  section?: string | null;
}

export interface TableListDeposit {
  /** Whole dollars with cents as a decimal, e.g. 1000.0 */
  amount: number;
  currency: string;
  status: "paid" | "pending" | "refunded" | "forfeited";
}

export type TableListStatus = "confirmed" | "seated" | "completed" | "cancelled" | "no_show" | "pending";

export interface TableListReservation {
  id: string;
  status: TableListStatus;
  /** Calendar date of the event as the venue sells it, YYYY-MM-DD. */
  date: string;
  /** Reserved arrival time, ISO 8601 with offset. */
  arrival_at: string;
  table: TableListTable | null;
  party_size: number;
  guest: TableListGuest;
  deposit: TableListDeposit | null;
  /** Bottle-service minimum in dollars; null when the table default applies. */
  minimum_spend: number | null;
  booked_by?: { id: string; name: string } | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface TableListReservationsPage {
  reservations: TableListReservation[];
  pagination: {
    page: number;
    per_page: number;
    total: number;
    total_pages: number;
  };
}
