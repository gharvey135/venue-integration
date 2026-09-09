/**
 * The one seam between "talks to a vendor API" and "reads a recorded file".
 * Source clients depend only on JsonTransport, so pagination, auth, and
 * normalization code is exercised identically in fixture and live mode.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Query = Record<string, string | number | boolean | null | undefined>;

export interface JsonTransport {
  getJson<T>(path: string, query?: Query, headers?: Record<string, string>): Promise<T>;
  postJson<T>(path: string, body: unknown, query?: Query, headers?: Record<string, string>): Promise<T>;
}

export interface FixtureRequest {
  method: "GET" | "POST";
  path: string;
  query: Record<string, string>;
}

export class FixtureNotFoundError extends Error {
  override name = "FixtureNotFoundError";
  constructor(file: string, request: FixtureRequest) {
    super(
      `No fixture at ${file} for ${request.method} ${request.path}${
        Object.keys(request.query).length ? ` ${JSON.stringify(request.query)}` : ""
      }. Record one or switch the source to live mode.`,
    );
  }
}

function normalizeQuery(query?: Query): Record<string, string> {
  const out: Record<string, string> = {};
  if (!query) return out;
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}

/**
 * A transport that resolves each request to a JSON file under `rootDir`.
 * `resolve` maps a request to a relative file path; it is the only place a
 * source's fixture layout is described.
 */
export function createFixtureTransport(rootDir: string, resolve: (request: FixtureRequest) => string): JsonTransport {
  const load = <T>(request: FixtureRequest): Promise<T> => {
    const relative = resolve(request);
    const file = join(rootDir, relative);
    if (!existsSync(file)) return Promise.reject(new FixtureNotFoundError(file, request));
    return Promise.resolve(JSON.parse(readFileSync(file, "utf8")) as T);
  };
  return {
    getJson: <T>(path: string, query?: Query) => load<T>({ method: "GET", path, query: normalizeQuery(query) }),
    postJson: <T>(path: string, _body: unknown, query?: Query) => load<T>({ method: "POST", path, query: normalizeQuery(query) }),
  };
}
