import { assertPosCredentials, type AppConfig } from "../../config.js";
import type { BusinessDate, Check, PosSource } from "../../domain/models.js";
import type { VenueConfig } from "../../domain/venue.js";
import { HttpClient } from "../../http/client.js";
import { createFixtureTransport, type JsonTransport } from "../transport.js";
import { ToastClient, toastFixturePath } from "./toast/client.js";
import { normalizeToastOrders } from "./toast/normalize.js";
import { UnionClient, unionFixturePath } from "./union/client.js";
import { normalizeUnionCheck } from "./union/normalize.js";

/**
 * Every POS looks the same to the rest of the service: closed checks for one
 * business date, already normalized. The venue config picks the adapter.
 */
export interface PosAdapter {
  readonly source: PosSource;
  readonly name: string;
  listClosedChecks(businessDate: BusinessDate): Promise<Check[]>;
}

export function createPosAdapter(config: AppConfig, venue: VenueConfig): PosAdapter {
  assertPosCredentials(config, venue.posAdapter);
  const fixture = config.pos.mode === "fixture";
  const http = (baseUrl: string, headers: Record<string, string>): JsonTransport =>
    new HttpClient({ baseUrl, headers, timeoutMs: config.http.timeoutMs, maxRetries: config.http.maxRetries });

  if (venue.posAdapter === "union") {
    const transport = fixture
      ? createFixtureTransport(config.fixturesDir, (req) => unionFixturePath(venue.id, req.query))
      : http(config.pos.union.baseUrl, { authorization: `Bearer ${config.pos.union.apiKey}` });
    const client = new UnionClient(transport);
    return {
      source: "union",
      name: `union(${config.pos.mode})`,
      async listClosedChecks(businessDate) {
        const raw = await client.listClosedChecks(businessDate);
        return raw.flatMap((c) => {
          const check = normalizeUnionCheck(c, venue);
          return check ? [check] : [];
        });
      },
    };
  }

  const transport = fixture
    ? createFixtureTransport(config.fixturesDir, (req) => toastFixturePath(venue.id, req))
    : http(config.pos.toast.baseUrl, {});
  const client = new ToastClient(transport, {
    clientId: config.pos.toast.clientId,
    clientSecret: config.pos.toast.clientSecret,
    restaurantGuid: config.pos.toast.restaurantGuid,
  });
  return {
    source: "toast",
    name: `toast(${config.pos.mode})`,
    async listClosedChecks(businessDate) {
      const orders = await client.listOrders(businessDate);
      return normalizeToastOrders(orders, venue);
    },
  };
}
