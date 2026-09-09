import type { BusinessDate } from "../../../domain/models.js";
import type { FixtureRequest, JsonTransport } from "../../transport.js";
import type { ToastAuthResponse, ToastOrder } from "./types.js";

export const TOAST_PAGE_SIZE = 100;
const MAX_PAGES = 200;
/** Refresh the bearer token this long before Toast says it expires. */
const TOKEN_SKEW_MS = 60_000;

export interface ToastCredentials {
  clientId: string;
  clientSecret: string;
  restaurantGuid: string;
}

/**
 * Raw Toast client. Handles the OAuth machine-client login, the
 * Toast-Restaurant-External-ID header, and page-number pagination
 * (Toast returns an empty array past the last page).
 */
export class ToastClient {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly transport: JsonTransport,
    private readonly credentials: ToastCredentials,
    private readonly now: () => number = Date.now,
  ) {}

  private async bearer(): Promise<string> {
    if (this.token && this.token.expiresAt - TOKEN_SKEW_MS > this.now()) return this.token.value;
    const auth = await this.transport.postJson<ToastAuthResponse>("/authentication/v1/authentication/login", {
      clientId: this.credentials.clientId,
      clientSecret: this.credentials.clientSecret,
      userAccessType: "TOAST_MACHINE_CLIENT",
    });
    this.token = { value: auth.token.accessToken, expiresAt: this.now() + auth.token.expiresIn * 1000 };
    return this.token.value;
  }

  async listOrders(businessDate: BusinessDate): Promise<ToastOrder[]> {
    const headers = {
      authorization: `Bearer ${await this.bearer()}`,
      "toast-restaurant-external-id": this.credentials.restaurantGuid,
    };
    const all: ToastOrder[] = [];
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) throw new Error(`Toast pagination exceeded ${MAX_PAGES} pages for ${businessDate}`);
      const orders = await this.transport.getJson<ToastOrder[]>(
        "/orders/v2/ordersBulk",
        { businessDate: businessDate.replaceAll("-", ""), page, pageSize: TOAST_PAGE_SIZE },
        headers,
      );
      if (orders.length === 0) break;
      all.push(...orders);
      if (orders.length < TOAST_PAGE_SIZE) break;
    }
    return all;
  }
}

export function toastFixturePath(venueId: string, request: FixtureRequest): string {
  if (request.method === "POST") return "toast/auth.json";
  const bd = request.query["businessDate"] ?? "unknown";
  const iso = bd.length === 8 ? `${bd.slice(0, 4)}-${bd.slice(4, 6)}-${bd.slice(6, 8)}` : bd;
  return `toast/${venueId}/${iso}/page-${request.query["page"] ?? "1"}.json`;
}
