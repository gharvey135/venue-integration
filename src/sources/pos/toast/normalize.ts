import { businessDateOf, type Check, type CheckItem, type Tender, type TenderType } from "../../../domain/models.js";
import type { VenueConfig } from "../../../domain/venue.js";
import { dollarsToCents, NormalizeError } from "../../tablelist/normalize.js";
import type { ToastCheck, ToastOrder, ToastPayment } from "./types.js";

/** Toast emits "+0000" style offsets which are not valid ISO 8601 for Date.parse in every runtime. */
export function normalizeToastTimestamp(value: string): string {
  const fixed = value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  if (Number.isNaN(Date.parse(fixed))) throw new NormalizeError(`Unparseable Toast timestamp "${value}"`);
  return fixed;
}

/** Payments that actually took money. A re-run card leaves a VOIDED payment beside the CAPTURED one. */
const VALID_PAYMENT_STATUSES: ReadonlySet<string> = new Set(["AUTHORIZED", "CAPTURED", "PAID", "CLOSED"]);

function takenPayments(check: ToastCheck): ToastPayment[] {
  return check.payments.filter((p) => {
    if (!p.paymentStatus) throw new NormalizeError(`Toast payment ${p.guid} on check ${check.guid} has no paymentStatus`);
    return VALID_PAYMENT_STATUSES.has(p.paymentStatus);
  });
}

function tenderType(payment: ToastPayment): TenderType {
  switch (payment.type) {
    case "CREDIT":
      return "card";
    case "CASH":
      return "cash";
    case "OTHER":
      return /deposit/i.test(payment.otherPayment?.name ?? "") ? "deposit" : "other";
    default:
      return "other";
  }
}

function tenderLabel(payment: ToastPayment): string | null {
  if (payment.otherPayment?.name) return payment.otherPayment.name;
  if (payment.cardType) return `${payment.cardType}${payment.last4Digits ? ` ${payment.last4Digits}` : ""}`;
  return null;
}

/**
 * One Toast order can hold several checks (split bills). Each closed,
 * non-voided check becomes its own domain Check; the order supplies table,
 * server and cover count. Covers are attributed to the first check so a
 * split does not double count guests.
 */
export function normalizeToastOrder(order: ToastOrder, venue: VenueConfig): Check[] {
  if (!order.guid) throw new NormalizeError("Toast order is missing guid");
  if (order.voided) return [];
  const serverName = order.server ? [order.server.firstName, order.server.lastName].filter(Boolean).join(" ") || null : null;
  const tableNumber = order.table?.name ? String(order.table.name) : null;

  const closedChecks = order.checks.filter((c: ToastCheck) => !c.voided && c.paymentStatus === "CLOSED" && c.closedDate);
  return closedChecks.map((check, index) => {
    const openedAt = normalizeToastTimestamp(check.openedDate);
    const closedAt = normalizeToastTimestamp(check.closedDate as string);
    const items: CheckItem[] = check.selections
      .filter((s) => !s.voided)
      .map((s) => ({
        name: s.displayName,
        quantity: s.quantity,
        unitPriceCents: s.quantity > 0 ? Math.round(dollarsToCents(s.preDiscountPrice) / s.quantity) : 0,
        totalCents: dollarsToCents(s.price),
        category: s.salesCategory?.name ?? null,
      }));
    const payments = takenPayments(check);
    const tenders: Tender[] = payments.map((p) => ({
      type: tenderType(p),
      amountCents: dollarsToCents(p.amount),
      label: tenderLabel(p),
    }));
    // Gratuity-flagged charges are server compensation and sit outside check.amount.
    // Non-gratuity charges (the card surcharge) are already inside check.amount,
    // so they come out of net sales and must not be added to the total again.
    let serviceChargeCents = 0;
    let surchargeCents = 0;
    for (const sc of check.appliedServiceCharges) {
      if (sc.gratuity) serviceChargeCents += dollarsToCents(sc.chargeAmount);
      else surchargeCents += dollarsToCents(sc.chargeAmount);
    }
    const tipCents = payments.reduce((sum, p) => sum + dollarsToCents(p.tipAmount ?? 0), 0);
    const amountCents = dollarsToCents(check.amount);
    const subtotalCents = amountCents - surchargeCents;
    const taxCents = dollarsToCents(check.taxAmount);

    return {
      id: check.guid,
      venueId: venue.id,
      source: "toast",
      businessDate: businessDateOf(openedAt, venue.timezone),
      tableNumber,
      openedAt,
      closedAt,
      covers: index === 0 ? order.numberOfGuests : 0,
      subtotalCents,
      taxCents,
      serviceChargeCents,
      tipCents,
      totalCents: amountCents + taxCents + serviceChargeCents + tipCents,
      serverName,
      items,
      tenders,
      raw: { order: { ...order, checks: undefined }, check },
    };
  });
}

export function normalizeToastOrders(orders: ToastOrder[], venue: VenueConfig): Check[] {
  return orders.flatMap((o) => normalizeToastOrder(o, venue));
}
