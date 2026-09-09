import { businessDateOf, type Check, type CheckItem, type Tender, type TenderType } from "../../../domain/models.js";
import type { VenueConfig } from "../../../domain/venue.js";
import { NormalizeError } from "../../tablelist/normalize.js";
import type { UnionCheck, UnionPaymentType } from "./types.js";

const TENDER_MAP: Record<UnionPaymentType, TenderType> = {
  CARD: "card",
  CASH: "cash",
  DEPOSIT: "deposit",
  COMP: "comp",
  GIFT_CARD: "other",
  HOUSE: "other",
};

function requireInt(value: unknown, field: string, checkId: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new NormalizeError(`Union check ${checkId}: ${field} must be integer cents, got ${String(value)}`);
  }
  return value;
}

/**
 * Raw Union check to the domain Check. Returns null for checks that should
 * not be reconciled (open or voided), so callers can filter with flatMap.
 */
export function normalizeUnionCheck(raw: UnionCheck, venue: VenueConfig): Check | null {
  if (!raw.check_id) throw new NormalizeError("Union check is missing check_id");
  if (raw.status !== "closed") return null;
  if (!raw.closed_at) throw new NormalizeError(`Union check ${raw.check_id} is closed but has no closed_at`);

  const id = raw.check_id;
  const subtotalGross = requireInt(raw.totals.subtotal, "totals.subtotal", id);
  const discounts = requireInt(raw.totals.discounts ?? 0, "totals.discounts", id);

  const items: CheckItem[] = (raw.items ?? []).map((item) => ({
    name: item.name,
    quantity: item.quantity,
    unitPriceCents: requireInt(item.unit_price, `item ${item.sku} unit_price`, id),
    totalCents: requireInt(item.total, `item ${item.sku} total`, id),
    category: item.category ?? null,
  }));

  const tenders: Tender[] = (raw.payments ?? []).map((p) => ({
    type: TENDER_MAP[p.type] ?? "other",
    amountCents: requireInt(p.amount, `payment ${p.type} amount`, id),
    label: p.reference ?? (p.card_brand ? `${p.card_brand}${p.last4 ? ` ${p.last4}` : ""}` : null),
  }));

  return {
    id,
    venueId: venue.id,
    source: "union",
    businessDate: businessDateOf(raw.opened_at, venue.timezone),
    tableNumber: raw.table?.name ? String(raw.table.name) : null,
    openedAt: raw.opened_at,
    closedAt: raw.closed_at,
    covers: raw.guest_count,
    subtotalCents: subtotalGross - discounts,
    taxCents: requireInt(raw.totals.tax, "totals.tax", id),
    serviceChargeCents: requireInt(raw.totals.service_charge, "totals.service_charge", id),
    tipCents: requireInt(raw.totals.tip, "totals.tip", id),
    totalCents: requireInt(raw.totals.total, "totals.total", id),
    serverName: raw.employee?.display_name ?? null,
    items,
    tenders,
    raw,
  };
}
