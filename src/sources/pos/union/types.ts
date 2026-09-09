/**
 * Raw Union POS shapes from GET /v2/checks. Union reports money in integer
 * cents and timestamps in UTC.
 */

export type UnionCheckStatus = "open" | "closed" | "voided";
export type UnionPaymentType = "CARD" | "CASH" | "DEPOSIT" | "COMP" | "GIFT_CARD" | "HOUSE";

export interface UnionTable {
  id: string;
  name: string;
}

export interface UnionEmployee {
  id: string;
  display_name: string;
}

export interface UnionTotals {
  subtotal: number;
  discounts: number;
  tax: number;
  service_charge: number;
  tip: number;
  total: number;
}

export interface UnionItem {
  sku: string;
  name: string;
  category: string | null;
  quantity: number;
  unit_price: number;
  total: number;
}

export interface UnionPayment {
  type: UnionPaymentType;
  amount: number;
  card_brand?: string | null;
  last4?: string | null;
  reference?: string | null;
}

export interface UnionCheck {
  check_id: string;
  check_number: number;
  status: UnionCheckStatus;
  business_date: string;
  table: UnionTable | null;
  tab_name: string | null;
  opened_at: string;
  closed_at: string | null;
  guest_count: number;
  employee: UnionEmployee | null;
  totals: UnionTotals;
  items: UnionItem[];
  payments: UnionPayment[];
}

export interface UnionChecksPage {
  data: UnionCheck[];
  next_cursor: string | null;
}
