import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Cents, PosSource } from "./models.js";

/** One physical table as the owners think about it: where it is, who hosts it, what it must sell. */
export interface TableConfig {
  number: string;
  section: string;
  hostStation: string;
  seats: number;
  /** Default bottle-service minimum. A reservation's own minimum overrides it. */
  minimumCents: Cents;
}

export interface SectionConfig {
  name: string;
  hostStation: string;
}

export interface VenueConfig {
  id: string;
  name: string;
  /** IANA time zone used for business-date attribution. */
  timezone: string;
  posAdapter: PosSource;
  /** Section name reported for checks whose table is not in the map (bar tabs, service bar). */
  unmappedSection: string;
  sections: SectionConfig[];
  tables: TableConfig[];
}

/** Shape of config/venues/<id>.json. Minimums are whole dollars for readability. */
interface VenueFile {
  id: string;
  name: string;
  timezone: string;
  posAdapter: string;
  unmappedSection?: string;
  sections: Array<{
    name: string;
    hostStation: string;
    tables: Array<{ number: string; seats: number; minimum: number }>;
  }>;
}

export class VenueConfigError extends Error {
  override name = "VenueConfigError";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function requireString(obj: Record<string, unknown>, key: string, ctx: string): string {
  const v = obj[key];
  if (typeof v !== "string" || v.length === 0) throw new VenueConfigError(`${ctx}: "${key}" must be a non-empty string`);
  return v;
}

function requireNumber(obj: Record<string, unknown>, key: string, ctx: string): number {
  const v = obj[key];
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new VenueConfigError(`${ctx}: "${key}" must be a non-negative number`);
  return v;
}

export function parseVenueConfig(json: unknown): VenueConfig {
  if (!isRecord(json)) throw new VenueConfigError("venue config must be an object");
  const file = json as unknown as VenueFile;
  const ctx = `venue ${String(file.id ?? "?")}`;
  const id = requireString(json, "id", ctx);
  const name = requireString(json, "name", ctx);
  const timezone = requireString(json, "timezone", ctx);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new VenueConfigError(`${ctx}: unknown time zone "${timezone}"`);
  }
  const posAdapter = requireString(json, "posAdapter", ctx);
  if (posAdapter !== "union" && posAdapter !== "toast") {
    throw new VenueConfigError(`${ctx}: posAdapter must be "union" or "toast", got "${posAdapter}"`);
  }
  if (!Array.isArray(file.sections) || file.sections.length === 0) {
    throw new VenueConfigError(`${ctx}: "sections" must be a non-empty array`);
  }

  const sections: SectionConfig[] = [];
  const tables: TableConfig[] = [];
  const seen = new Set<string>();
  for (const rawSection of file.sections) {
    if (!isRecord(rawSection)) throw new VenueConfigError(`${ctx}: section entries must be objects`);
    const sectionName = requireString(rawSection, "name", ctx);
    const hostStation = requireString(rawSection, "hostStation", `${ctx} section ${sectionName}`);
    sections.push({ name: sectionName, hostStation });
    const rawTables = rawSection["tables"];
    if (!Array.isArray(rawTables) || rawTables.length === 0) {
      throw new VenueConfigError(`${ctx} section ${sectionName}: "tables" must be a non-empty array`);
    }
    for (const rawTable of rawTables) {
      if (!isRecord(rawTable)) throw new VenueConfigError(`${ctx}: table entries must be objects`);
      const number = requireString(rawTable, "number", `${ctx} section ${sectionName}`);
      if (seen.has(number)) throw new VenueConfigError(`${ctx}: table "${number}" appears twice`);
      seen.add(number);
      tables.push({
        number,
        section: sectionName,
        hostStation,
        seats: requireNumber(rawTable, "seats", `${ctx} table ${number}`),
        minimumCents: Math.round(requireNumber(rawTable, "minimum", `${ctx} table ${number}`) * 100),
      });
    }
  }

  return {
    id,
    name,
    timezone,
    posAdapter,
    unmappedSection: typeof file.unmappedSection === "string" ? file.unmappedSection : "Unmapped",
    sections,
    tables,
  };
}

export function loadVenueConfig(venueId: string, dir: string): VenueConfig {
  const path = join(dir, `${venueId}.json`);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new VenueConfigError(`No venue config at ${path}`);
  }
  const parsed = parseVenueConfig(JSON.parse(text));
  if (parsed.id !== venueId) {
    throw new VenueConfigError(`${path} declares id "${parsed.id}" but was loaded as "${venueId}"`);
  }
  return parsed;
}

export function findTable(venue: VenueConfig, tableNumber: string | null): TableConfig | undefined {
  if (tableNumber === null) return undefined;
  return venue.tables.find((t) => t.number === tableNumber);
}

export function sectionOf(venue: VenueConfig, tableNumber: string | null): string {
  return findTable(venue, tableNumber)?.section ?? venue.unmappedSection;
}

/** Empty for unmapped tables: bar tabs have no host station. */
export function hostStationOf(venue: VenueConfig, tableNumber: string | null): string {
  return findTable(venue, tableNumber)?.hostStation ?? "";
}

/** True when both tables exist in the map and sit in the same section. */
export function sameSection(venue: VenueConfig, a: string | null, b: string | null): boolean {
  const ta = findTable(venue, a);
  const tb = findTable(venue, b);
  return ta !== undefined && tb !== undefined && ta.section === tb.section;
}
