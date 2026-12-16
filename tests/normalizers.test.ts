import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadVenueConfig } from "../src/domain/venue.js";
import { normalizeToastOrder, normalizeToastTimestamp } from "../src/sources/pos/toast/normalize.js";
import type { ToastOrder } from "../src/sources/pos/toast/types.js";
import { normalizeUnionCheck } from "../src/sources/pos/union/normalize.js";
import type { UnionCheck } from "../src/sources/pos/union/types.js";
import { dollarsToCents, normalizeReservation, NormalizeError } from "../src/sources/tablelist/normalize.js";
import type { TableListReservation } from "../src/sources/tablelist/types.js";

const luna = loadVenueConfig("luna", "config/venues");
const lobby = loadVenueConfig("lobby", "config/venues");

function rawReservation(overrides: Partial<TableListReservation> = {}): TableListReservation {
  return {
    id: "tl_abc",
    status: "confirmed",
    date: "2026-09-04",
    arrival_at: "2026-09-04T22:00:00-05:00",
    table: { id: "tbl_1", number: "101", section: "Skyline" },
    party_size: 8,
    guest: { first_name: "Marcus", last_name: "Delgado" },
    deposit: { amount: 1000, currency: "USD", status: "paid" },
    minimum_spend: 5000,
    booked_by: { id: "h1", name: "Ava Sterling" },
    ...overrides,
  };
}

describe("TableList normalize", () => {
  it("maps a reservation to the domain shape with cents and a derived business date", () => {
    const r = normalizeReservation(rawReservation(), luna);
    expect(r).toMatchObject({
      id: "tl_abc",
      venueId: "luna",
      businessDate: "2026-09-04",
      tableNumber: "101",
      guestName: "Marcus Delgado",
      partySize: 8,
      depositCents: 100000,
      minimumCents: 500000,
      status: "confirmed",
      hostName: "Ava Sterling",
    });
    expect(r.raw).toBe(r.raw);
  });

  it("derives the business date from arrival time even when the label says otherwise", () => {
    const r = normalizeReservation(rawReservation({ date: "2026-09-05", arrival_at: "2026-09-05T00:30:00-05:00" }), luna);
    expect(r.businessDate).toBe("2026-09-04");
  });

  it("treats a missing or refunded deposit as zero and a null minimum as venue default", () => {
    expect(normalizeReservation(rawReservation({ deposit: null, minimum_spend: null }), luna)).toMatchObject({ depositCents: 0, minimumCents: null });
    expect(normalizeReservation(rawReservation({ deposit: { amount: 250, currency: "USD", status: "refunded" } }), luna).depositCents).toBe(0);
  });

  it("maps vendor statuses and rejects unknown ones", () => {
    expect(normalizeReservation(rawReservation({ status: "pending" }), luna).status).toBe("confirmed");
    expect(normalizeReservation(rawReservation({ status: "cancelled" }), luna).status).toBe("cancelled");
    expect(() => normalizeReservation(rawReservation({ status: "weird" as TableListReservation["status"] }), luna)).toThrow(NormalizeError);
  });

  it("rejects a reservation without a table", () => {
    expect(() => normalizeReservation(rawReservation({ table: null }), luna)).toThrow(/has no table/);
  });

  it("rounds dollars to cents without float drift", () => {
    expect(dollarsToCents(19.99)).toBe(1999);
    expect(dollarsToCents(0.1 + 0.2)).toBe(30);
    expect(dollarsToCents(1234.5)).toBe(123450);
  });
});

function rawUnion(overrides: Partial<UnionCheck> = {}): UnionCheck {
  return {
    check_id: "un_1",
    check_number: 1041,
    status: "closed",
    business_date: "2026-09-04",
    table: { id: "tbl_101", name: "101" },
    tab_name: null,
    opened_at: "2026-09-05T03:05:12Z",
    closed_at: "2026-09-05T05:20:44Z",
    guest_count: 8,
    employee: { id: "emp_104", display_name: "Dana W." },
    totals: { subtotal: 562800, discounts: 0, tax: 46431, service_charge: 112560, tip: 0, total: 721791 },
    items: [{ sku: "SKU-DOM", name: "Dom Perignon Brut 750ml", category: "Champagne", quantity: 2, unit_price: 85000, total: 170000 }],
    payments: [
      { type: "DEPOSIT", amount: 100000, reference: "TableList tl_abc" },
      { type: "CARD", amount: 621791, card_brand: "VISA", last4: "4242" },
    ],
    ...overrides,
  };
}

describe("Union normalize", () => {
  it("maps a closed check to the domain shape", () => {
    const c = normalizeUnionCheck(rawUnion(), luna);
    expect(c).toMatchObject({
      id: "un_1",
      venueId: "luna",
      source: "union",
      businessDate: "2026-09-04",
      tableNumber: "101",
      covers: 8,
      subtotalCents: 562800,
      taxCents: 46431,
      serviceChargeCents: 112560,
      tipCents: 0,
      totalCents: 721791,
      serverName: "Dana W.",
    });
    expect(c?.items[0]).toEqual({ name: "Dom Perignon Brut 750ml", quantity: 2, unitPriceCents: 85000, totalCents: 170000, category: "Champagne" });
    expect(c?.tenders).toEqual([
      { type: "deposit", amountCents: 100000, label: "TableList tl_abc" },
      { type: "card", amountCents: 621791, label: "VISA 4242" },
    ]);
  });

  it("assigns a 1:30am UTC-stamped check to the prior business date in venue time", () => {
    // 06:30Z is 01:30 CDT.
    const c = normalizeUnionCheck(rawUnion({ opened_at: "2026-09-05T06:30:00Z", closed_at: "2026-09-05T07:30:00Z" }), luna);
    expect(c?.businessDate).toBe("2026-09-04");
  });

  it("nets discounts out of the subtotal", () => {
    const c = normalizeUnionCheck(rawUnion({ totals: { subtotal: 10000, discounts: 1500, tax: 701, service_charge: 0, tip: 1700, total: 10901 } }), luna);
    expect(c?.subtotalCents).toBe(8500);
  });

  it("skips open and voided checks", () => {
    expect(normalizeUnionCheck(rawUnion({ status: "voided" }), luna)).toBeNull();
    expect(normalizeUnionCheck(rawUnion({ status: "open", closed_at: null }), luna)).toBeNull();
  });

  it("gives bar tabs a null table", () => {
    const c = normalizeUnionCheck(rawUnion({ table: null, tab_name: "Bar - Kyle" }), luna);
    expect(c?.tableNumber).toBeNull();
  });

  it("rejects non-integer money", () => {
    expect(() => normalizeUnionCheck(rawUnion({ totals: { subtotal: 100.5, discounts: 0, tax: 0, service_charge: 0, tip: 0, total: 0 } }), luna)).toThrow(NormalizeError);
  });
});

function rawToast(overrides: Partial<ToastOrder> = {}): ToastOrder {
  return {
    guid: "order-1",
    businessDate: 20260904,
    openedDate: "2026-09-05T03:06:10.000+0000",
    closedDate: "2026-09-05T05:30:00.000+0000",
    voided: false,
    numberOfGuests: 6,
    table: { guid: "t-11", name: "11" },
    server: { guid: "s-1", firstName: "Marisol", lastName: "V." },
    checks: [
      {
        guid: "check-a",
        displayNumber: "1",
        openedDate: "2026-09-05T03:06:10.000+0000",
        closedDate: "2026-09-05T05:30:00.000+0000",
        voided: false,
        paymentStatus: "CLOSED",
        amount: 1936.0,
        taxAmount: 159.72,
        totalAmount: 2482.92,
        appliedServiceCharges: [{ guid: "sc", name: "20% Service Charge", chargeAmount: 387.2, gratuity: true }],
        selections: [
          { guid: "sel-1", displayName: "Grey Goose 1L", quantity: 2, preDiscountPrice: 960, price: 960, voided: false, salesCategory: { guid: "cat", name: "Vodka" } },
          { guid: "sel-2", displayName: "Comp shot", quantity: 1, preDiscountPrice: 12, price: 0, voided: true, salesCategory: null },
        ],
        payments: [
          { guid: "p1", type: "OTHER", amount: 250, tipAmount: 0, paymentStatus: "CAPTURED", otherPayment: { guid: "op", name: "TableList Deposit" } },
          { guid: "p2", type: "CREDIT", amount: 2232.92, tipAmount: 0, paymentStatus: "CAPTURED", cardType: "VISA", last4Digits: "1111" },
        ],
      },
      {
        guid: "check-b",
        displayNumber: "2",
        openedDate: "2026-09-05T04:10:00.000+0000",
        closedDate: "2026-09-05T05:28:00.000+0000",
        voided: false,
        paymentStatus: "CLOSED",
        amount: 443.0,
        taxAmount: 36.55,
        totalAmount: 568.15,
        appliedServiceCharges: [{ guid: "sc2", name: "20% Service Charge", chargeAmount: 88.6, gratuity: true }],
        selections: [{ guid: "sel-3", displayName: "Casamigos Blanco 750ml", quantity: 1, preDiscountPrice: 375, price: 375, voided: false }],
        payments: [{ guid: "p3", type: "CREDIT", amount: 568.15, tipAmount: 0, paymentStatus: "CAPTURED", cardType: "AMEX" }],
      },
    ],
    ...overrides,
  };
}

describe("Toast normalize", () => {
  it("produces the same Check shape as Union, in cents, one per Toast check", () => {
    const checks = normalizeToastOrder(rawToast(), lobby);
    expect(checks).toHaveLength(2);
    const [a, b] = checks;
    expect(a).toMatchObject({
      id: "check-a",
      venueId: "lobby",
      source: "toast",
      businessDate: "2026-09-04",
      tableNumber: "11",
      openedAt: "2026-09-05T03:06:10.000+00:00",
      covers: 6,
      subtotalCents: 193600,
      taxCents: 15972,
      serviceChargeCents: 38720,
      tipCents: 0,
      totalCents: 248292,
      serverName: "Marisol V.",
    });
    expect(a?.tenders).toEqual([
      { type: "deposit", amountCents: 25000, label: "TableList Deposit" },
      { type: "card", amountCents: 223292, label: "VISA 1111" },
    ]);
    // Voided selections are dropped; covers are only counted once per order.
    expect(a?.items).toEqual([{ name: "Grey Goose 1L", quantity: 2, unitPriceCents: 48000, totalCents: 96000, category: "Vodka" }]);
    expect(b?.covers).toBe(0);
    expect(b?.subtotalCents).toBe(44300);
  });

  it("applies the 6am rule using venue time, not Toast's businessDate field", () => {
    const early = rawToast({ businessDate: 20260905 });
    expect(normalizeToastOrder(early, lobby)[0]?.businessDate).toBe("2026-09-04");
  });

  it("skips voided orders and non-closed checks", () => {
    expect(normalizeToastOrder(rawToast({ voided: true }), lobby)).toEqual([]);
    const order = rawToast();
    const open = order.checks[1];
    if (open) open.paymentStatus = "OPEN";
    expect(normalizeToastOrder(order, lobby).map((c) => c.id)).toEqual(["check-a"]);
  });

  it("gives bar orders a null table and keeps tips", () => {
    const order = rawToast({ table: null });
    const first = order.checks[0];
    if (first) first.payments = [{ guid: "p", type: "CREDIT", amount: 100, tipAmount: 20, paymentStatus: "CAPTURED" }];
    const [c] = normalizeToastOrder(order, lobby);
    expect(c?.tableNumber).toBeNull();
    expect(c?.tipCents).toBe(2000);
  });

  it("keeps the non-gratuity card surcharge out of net sales and counts it once in the total", () => {
    // Verified on a real night: check.amount = item sales + card surcharge, and
    // check.amount + tax + gratuity service charges = captured payment.amount.
    const order = rawToast();
    const first = order.checks[0];
    if (first) {
      first.amount = 1936.0 + 58.08;
      first.appliedServiceCharges = [
        { guid: "sc", name: "20% Service Charge", chargeAmount: 387.2, gratuity: true },
        { guid: "cc", name: "Credit Card Surcharge", chargeAmount: 58.08, gratuity: false },
      ];
      first.payments = [
        { guid: "p1", type: "OTHER", amount: 250, tipAmount: 0, paymentStatus: "CAPTURED", otherPayment: { guid: "op", name: "TableList Deposit" } },
        { guid: "p2", type: "CREDIT", amount: 2291.0, tipAmount: 300, paymentStatus: "CAPTURED", cardType: "VISA", last4Digits: "1111" },
      ];
    }
    const [c] = normalizeToastOrder(order, lobby);
    expect(c?.subtotalCents).toBe(193600); // what counts toward the minimum
    expect(c?.serviceChargeCents).toBe(38720); // gratuity only
    expect(c?.taxCents).toBe(15972);
    expect(c?.tipCents).toBe(30000);
    // amount (incl. surcharge) + tax + gratuity + tip; surcharge counted exactly once
    expect(c?.totalCents).toBe(199408 + 15972 + 38720 + 30000);
    // ties out to the tenders actually taken
    const tendered = (c?.tenders ?? []).reduce((sum, t) => sum + t.amountCents, 0);
    expect(tendered + (c?.tipCents ?? 0)).toBe(c?.totalCents);
  });

  it("ignores voided and denied payments, so a re-run card is not counted twice", () => {
    const order = rawToast();
    const second = order.checks[1];
    if (second) {
      second.payments = [
        { guid: "p3", type: "CREDIT", amount: 568.15, tipAmount: 100, paymentStatus: "VOIDED", cardType: "AMEX" },
        { guid: "p4", type: "CREDIT", amount: 568.15, tipAmount: 0, paymentStatus: "DENIED", cardType: "AMEX" },
        { guid: "p5", type: "CREDIT", amount: 568.15, tipAmount: 100, paymentStatus: "CAPTURED", cardType: "AMEX" },
      ];
    }
    const [, b] = normalizeToastOrder(order, lobby);
    expect(b?.tenders).toEqual([{ type: "card", amountCents: 56815, label: "AMEX" }]);
    expect(b?.tipCents).toBe(10000);
  });

  it("refuses a payment with no status instead of guessing whether it was taken", () => {
    const order = rawToast();
    const first = order.checks[0];
    if (first) first.payments = [{ guid: "p", type: "CREDIT", amount: 100, tipAmount: 0 } as never];
    expect(() => normalizeToastOrder(order, lobby)).toThrow(NormalizeError);
  });

  it("repairs Toast's colon-less UTC offset", () => {
    expect(normalizeToastTimestamp("2026-09-05T03:05:12.000+0000")).toBe("2026-09-05T03:05:12.000+00:00");
    expect(normalizeToastTimestamp("2026-09-04T22:05:12.000-0500")).toBe("2026-09-04T22:05:12.000-05:00");
    expect(() => normalizeToastTimestamp("yesterday")).toThrow(NormalizeError);
  });
});

describe("fixture shape parity", () => {
  it("both adapters normalize their recorded fixtures into identical key sets", () => {
    const unionPage = JSON.parse(readFileSync("fixtures/union/luna/2026-09-04/page-1.json", "utf8")) as { data: UnionCheck[] };
    const toastPage = JSON.parse(readFileSync("fixtures/toast/lobby/2026-09-04/page-1.json", "utf8")) as ToastOrder[];
    const union = normalizeUnionCheck(unionPage.data[0] as UnionCheck, luna);
    const toast = normalizeToastOrder(toastPage[0] as ToastOrder, lobby)[0];
    expect(Object.keys(union ?? {}).sort()).toEqual(Object.keys(toast ?? {}).sort());
  });
});
