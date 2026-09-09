/**
 * Environment parsing with validation. No library: a small schema table drives
 * parsing, defaults, and error messages. Every variable is documented in
 * .env.example.
 */

export type SourceMode = "fixture" | "live";

export interface AppConfig {
  dbPath: string;
  venuesDir: string;
  fixturesDir: string;
  tablelist: {
    mode: SourceMode;
    baseUrl: string;
    apiKey: string;
  };
  pos: {
    mode: SourceMode;
    union: { baseUrl: string; apiKey: string };
    toast: { baseUrl: string; clientId: string; clientSecret: string; restaurantGuid: string };
  };
  http: {
    timeoutMs: number;
    maxRetries: number;
  };
}

export class ConfigError extends Error {
  override name = "ConfigError";
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
}

type Env = Record<string, string | undefined>;

interface FieldSpec<T> {
  parse: (raw: string, key: string) => T;
  /** Default when the variable is unset or blank. If absent the variable is required. */
  default?: T;
}

const string = (dflt?: string): FieldSpec<string> => ({
  parse: (raw) => raw,
  ...(dflt === undefined ? {} : { default: dflt }),
});

const mode = (dflt: SourceMode): FieldSpec<SourceMode> => ({
  parse: (raw, key) => {
    if (raw === "fixture" || raw === "live") return raw;
    throw new Error(`${key} must be "fixture" or "live", got "${raw}"`);
  },
  default: dflt,
});

const int = (dflt: number, min: number, max: number): FieldSpec<number> => ({
  parse: (raw, key) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new Error(`${key} must be an integer between ${min} and ${max}, got "${raw}"`);
    }
    return n;
  },
  default: dflt,
});

function readField<T>(env: Env, key: string, spec: FieldSpec<T>, problems: string[]): T | undefined {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") {
    if ("default" in spec && spec.default !== undefined) return spec.default;
    problems.push(`${key} is required`);
    return undefined;
  }
  try {
    return spec.parse(raw.trim(), key);
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

/**
 * Parse and validate configuration from an environment map. Live-mode
 * credentials are only required when the matching mode is "live", so the
 * fixture demo runs with zero variables set.
 */
export function loadConfig(env: Env = process.env): AppConfig {
  const problems: string[] = [];

  const tablelistMode = readField(env, "TABLELIST_MODE", mode("fixture"), problems) ?? "fixture";
  const posMode = readField(env, "POS_MODE", mode("fixture"), problems) ?? "fixture";

  const optionalUnlessLive = (live: boolean, key: string): string => {
    const value = readField(env, key, live ? string() : string(""), problems);
    return value ?? "";
  };

  const config: AppConfig = {
    dbPath: readField(env, "DB_PATH", string("./data/luna.db"), problems) ?? "./data/luna.db",
    venuesDir: readField(env, "VENUES_DIR", string("./config/venues"), problems) ?? "./config/venues",
    fixturesDir: readField(env, "FIXTURES_DIR", string("./fixtures"), problems) ?? "./fixtures",
    tablelist: {
      mode: tablelistMode,
      baseUrl: readField(env, "TABLELIST_BASE_URL", string("https://api.tablelist.com"), problems) ?? "",
      apiKey: optionalUnlessLive(tablelistMode === "live", "TABLELIST_API_KEY"),
    },
    pos: {
      mode: posMode,
      union: {
        baseUrl: readField(env, "UNION_BASE_URL", string("https://api.unionpos.com"), problems) ?? "",
        // Union credentials are validated per venue at adapter construction, because a
        // Toast-only deployment should not need them. See sources/pos/pos.ts.
        apiKey: readField(env, "UNION_API_KEY", string(""), problems) ?? "",
      },
      toast: {
        baseUrl: readField(env, "TOAST_BASE_URL", string("https://ws-api.toasttab.com"), problems) ?? "",
        clientId: readField(env, "TOAST_CLIENT_ID", string(""), problems) ?? "",
        clientSecret: readField(env, "TOAST_CLIENT_SECRET", string(""), problems) ?? "",
        restaurantGuid: readField(env, "TOAST_RESTAURANT_GUID", string(""), problems) ?? "",
      },
    },
    http: {
      timeoutMs: readField(env, "HTTP_TIMEOUT_MS", int(10_000, 100, 120_000), problems) ?? 10_000,
      maxRetries: readField(env, "HTTP_MAX_RETRIES", int(3, 0, 10), problems) ?? 3,
    },
  };

  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

/** Throws a ConfigError listing every missing credential for the given POS adapter in live mode. */
export function assertPosCredentials(config: AppConfig, adapter: "union" | "toast"): void {
  if (config.pos.mode !== "live") return;
  const missing: string[] = [];
  if (adapter === "union") {
    if (!config.pos.union.apiKey) missing.push("UNION_API_KEY is required when POS_MODE=live and the venue uses union");
  } else {
    if (!config.pos.toast.clientId) missing.push("TOAST_CLIENT_ID is required when POS_MODE=live and the venue uses toast");
    if (!config.pos.toast.clientSecret) missing.push("TOAST_CLIENT_SECRET is required when POS_MODE=live and the venue uses toast");
    if (!config.pos.toast.restaurantGuid) missing.push("TOAST_RESTAURANT_GUID is required when POS_MODE=live and the venue uses toast");
  }
  if (missing.length > 0) throw new ConfigError(missing);
}
