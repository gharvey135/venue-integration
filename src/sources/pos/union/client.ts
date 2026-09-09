import type { BusinessDate } from "../../../domain/models.js";
import type { JsonTransport } from "../../transport.js";
import type { UnionCheck, UnionChecksPage } from "./types.js";

export const UNION_PAGE_SIZE = 25;
const MAX_PAGES = 500;

/** Raw Union client: cursor pagination over closed checks for one business date. */
export class UnionClient {
  constructor(private readonly transport: JsonTransport) {}

  async listClosedChecks(businessDate: BusinessDate): Promise<UnionCheck[]> {
    const all: UnionCheck[] = [];
    let cursor: string | null = null;
    for (let pages = 0; ; pages++) {
      if (pages >= MAX_PAGES) throw new Error(`Union pagination exceeded ${MAX_PAGES} pages for ${businessDate}`);
      const page: UnionChecksPage = await this.transport.getJson<UnionChecksPage>("/v2/checks", {
        business_date: businessDate,
        status: "closed",
        limit: UNION_PAGE_SIZE,
        cursor,
      });
      all.push(...page.data);
      if (!page.next_cursor) break;
      cursor = page.next_cursor;
    }
    return all;
  }
}

export function unionFixturePath(venueId: string, query: Record<string, string>): string {
  return `union/${venueId}/${query["business_date"] ?? "unknown"}/page-${query["cursor"] ?? "1"}.json`;
}
