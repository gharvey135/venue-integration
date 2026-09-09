import type { AppConfig } from "../../config.js";
import type { BusinessDate, Reservation } from "../../domain/models.js";
import type { VenueConfig } from "../../domain/venue.js";
import { HttpClient } from "../../http/client.js";
import { createFixtureTransport, type JsonTransport } from "../transport.js";
import { normalizeReservation } from "./normalize.js";
import type { TableListReservation, TableListReservationsPage } from "./types.js";

export const TABLELIST_PAGE_SIZE = 25;
const MAX_PAGES = 200;

/** Raw client: pagination only. Returns vendor shapes untouched. */
export class TableListClient {
  constructor(private readonly transport: JsonTransport) {}

  async listReservations(businessDate: BusinessDate): Promise<TableListReservation[]> {
    const all: TableListReservation[] = [];
    let page = 1;
    for (;;) {
      const response = await this.transport.getJson<TableListReservationsPage>("/v1/reservations", {
        date: businessDate,
        page,
        per_page: TABLELIST_PAGE_SIZE,
      });
      all.push(...response.reservations);
      if (page >= response.pagination.total_pages || response.reservations.length === 0) break;
      page += 1;
      if (page > MAX_PAGES) throw new Error(`TableList pagination exceeded ${MAX_PAGES} pages for ${businessDate}`);
    }
    return all;
  }
}

/** What the sync layer depends on: normalized reservations for one night. */
export interface ReservationSource {
  readonly name: string;
  listReservations(businessDate: BusinessDate): Promise<Reservation[]>;
}

export function tablelistFixturePath(venueId: string, query: Record<string, string>): string {
  return `tablelist/${venueId}/${query["date"] ?? "unknown"}/page-${query["page"] ?? "1"}.json`;
}

export function createTableListSource(config: AppConfig, venue: VenueConfig): ReservationSource {
  const transport: JsonTransport =
    config.tablelist.mode === "fixture"
      ? createFixtureTransport(config.fixturesDir, (req) => tablelistFixturePath(venue.id, req.query))
      : new HttpClient({
          baseUrl: config.tablelist.baseUrl,
          headers: { authorization: `Bearer ${config.tablelist.apiKey}` },
          timeoutMs: config.http.timeoutMs,
          maxRetries: config.http.maxRetries,
        });
  const client = new TableListClient(transport);
  return {
    name: `tablelist(${config.tablelist.mode})`,
    async listReservations(businessDate) {
      const raw = await client.listReservations(businessDate);
      return raw.map((r) => normalizeReservation(r, venue));
    },
  };
}
