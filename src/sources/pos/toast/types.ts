/**
 * Raw Toast shapes, the subset of the Orders API (GET /orders/v2/ordersBulk)
 * this service reads. Toast reports money as decimal dollars, timestamps as
 * "2026-09-05T03:05:12.000+0000" (no colon in the offset), and one order can
 * carry several checks when a party splits the bill.
 */

export interface ToastReference {
  guid: string;
  name?: string;
}

export interface ToastServer {
  guid: string;
  firstName?: string;
  lastName?: string;
}

export interface ToastSelection {
  guid: string;
  displayName: string;
  quantity: number;
  preDiscountPrice: number;
  price: number;
  voided: boolean;
  salesCategory?: ToastReference | null;
}

export type ToastPaymentType = "CREDIT" | "CASH" | "OTHER" | "HOUSE_ACCOUNT" | "GIFTCARD" | "REWARDCARD";

/** VOIDED (reversed) and DENIED (failed auth) payments carry amounts but took no money. */
export type ToastPaymentStatus = "AUTHORIZED" | "CAPTURED" | "PAID" | "CLOSED" | "VOIDED" | "DENIED" | "OPEN";

export interface ToastPayment {
  guid: string;
  type: ToastPaymentType;
  paymentStatus: ToastPaymentStatus;
  /** Pre-tip amount authorized. Includes tax, service charges and the card surcharge. */
  amount: number;
  tipAmount: number;
  cardType?: string | null;
  last4Digits?: string | null;
  otherPayment?: ToastReference | null;
}

export interface ToastServiceCharge {
  guid: string;
  name: string;
  chargeAmount: number;
  gratuity: boolean;
}

export interface ToastCheck {
  guid: string;
  displayNumber: string;
  openedDate: string;
  closedDate: string | null;
  voided: boolean;
  paymentStatus: "OPEN" | "PAID" | "CLOSED";
  /**
   * Pre-tax sales after discounts PLUS any non-gratuity service charge (the
   * card surcharge). Verified against every check on a real night; the API
   * docs do not say this.
   */
  amount: number;
  taxAmount: number;
  /** Excludes the card surcharge, unlike `amount`. Not used. */
  totalAmount: number;
  appliedServiceCharges: ToastServiceCharge[];
  selections: ToastSelection[];
  payments: ToastPayment[];
}

export interface ToastOrder {
  guid: string;
  /** Toast business date as an integer, e.g. 20260904. */
  businessDate: number;
  openedDate: string;
  closedDate: string | null;
  voided: boolean;
  numberOfGuests: number;
  table: ToastReference | null;
  server: ToastServer | null;
  checks: ToastCheck[];
}

export interface ToastAuthResponse {
  token: {
    tokenType: string;
    accessToken: string;
    expiresIn: number;
  };
  status: string;
}
