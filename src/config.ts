import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeBaseUrl, type ClientConfig } from "./bookorbit-client.js";
import { DEFAULT_PDF_EXTRACT_TIMEOUT_MS } from "./pdf-text.js";
import { isHeaderSafe } from "./redact.js";
import { readSessionFileSync, type StoredSession } from "./session-store.js";

export type AuthMode = "api_key" | "token" | "sso" | "password";

/** Where `bookorbit-mcp login` stores the SSO session unless BOOKORBIT_SESSION_FILE is set. */
export const DEFAULT_SESSION_FILE_NAME = "sso-session.json";

export interface AppConfig {
  client: ClientConfig;
  cacheDir: string;
  /** Wall-clock limit on one PDF text extraction (PDF_EXTRACT_TIMEOUT_MS, default 90 s). */
  pdfExtractTimeoutMs: number;
  /** BOOKORBIT_READ_ONLY: register no write tool at all. */
  readOnly: boolean;
  /** BOOKORBIT_AI_ANNOTATION_COLOR: the color that marks annotations this MCP creates. */
  annotationColor: string;
  /** The SSO session file path (used for SSO, and written by `bookorbit-mcp login`). */
  sessionFile: string;
  /** Why an existing session file is not used, for a stderr notice (never a secret). */
  sessionNotice?: string;
  /** The one auth method in use; see `loadConfig` for the precedence. */
  authMode: AuthMode;
  /** Configured auth variables that lose to a higher-precedence method (names only). */
  ignoredAuthVariables: string[];
  /** Auth variables that are set but blank, and therefore ignored (names only). */
  blankAuthVariables: string[];
  /** BOOKORBIT_* names (any case or stray whitespace) the server does not read. */
  unknownVariables: string[];
}

/** Every BOOKORBIT_* variable the server reads. */
export const BOOKORBIT_VARIABLES: readonly string[] = [
  "BOOKORBIT_URL",
  "BOOKORBIT_API_KEY",
  "BOOKORBIT_TOKEN",
  "BOOKORBIT_USERNAME",
  "BOOKORBIT_PASSWORD",
  "BOOKORBIT_SESSION_FILE",
  "BOOKORBIT_READ_ONLY",
  "BOOKORBIT_AI_ANNOTATION_COLOR",
];

/**
 * Names that look like this server's settings but are not one, such as a
 * misspelled BOOKORBIT_READONLY (which would silently leave writes on), a
 * lower-case name, or one with stray whitespace from a compose file.
 */
function unknownVariables(env: NodeJS.ProcessEnv): string[] {
  const known = new Set(BOOKORBIT_VARIABLES);
  return Object.keys(env).filter(
    (name) => /^\s*bookorbit_/i.test(name) && !known.has(name),
  );
}

/** The known variable an unknown name most likely meant: same letters and digits. */
function likelyMeant(name: string): string | undefined {
  const squash = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return BOOKORBIT_VARIABLES.find((known) => squash(known) === squash(name));
}

function cacheDirectory(env: NodeJS.ProcessEnv): string {
  return env.CACHE_DIR?.trim() || join(homedir(), ".cache", "bookorbit-mcp");
}

/** setTimeout's largest delay; a longer one would fire immediately. */
const MAX_TIMER_MS = 2_147_483_647;

/** PDF_EXTRACT_TIMEOUT_MS: whole milliseconds, or the default when unset or blank. */
function pdfExtractTimeout(env: NodeJS.ProcessEnv): number {
  const raw = env.PDF_EXTRACT_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_PDF_EXTRACT_TIMEOUT_MS;
  const ms = Number(raw);
  if (!/^\d+$/.test(raw) || ms < 1 || ms > MAX_TIMER_MS)
    throw new Error(
      `PDF_EXTRACT_TIMEOUT_MS must be a whole number of milliseconds from 1 to ${MAX_TIMER_MS} (got "${raw}").`,
    );
  return ms;
}

/** BOOKORBIT_READ_ONLY: true, 1 or yes (any case); unset or blank means writes stay enabled. */
function readOnlyMode(env: NodeJS.ProcessEnv): boolean {
  const raw = env.BOOKORBIT_READ_ONLY?.trim();
  if (!raw) return false;
  if (["true", "1", "yes"].includes(raw.toLowerCase())) return true;
  throw new Error(
    `BOOKORBIT_READ_ONLY must be true, 1 or yes to turn off the write tools; unset it to enable writes (got "${raw}").`,
  );
}

/**
 * The default marker color for annotations this MCP creates: a light indigo
 * that none of BookOrbit's highlight palettes offer, so the web reader, Kobo
 * and KOReader never assign it to an annotation a person made.
 */
export const DEFAULT_AI_ANNOTATION_COLOR = "#A5B4FC";

/**
 * Every color BookOrbit v3.10.0 assigns (`packages/types/src/annotation.ts`:
 * the web palette, KOReader's exact and app colors, and Kobo's four). A marker
 * among them could match annotations a person made.
 */
const BOOKORBIT_PALETTE_COLORS: ReadonlySet<string> = new Set([
  ...["#FACC15", "#4ADE80", "#38BDF8", "#F472B6", "#FB923C", "#F87171", "#84CC16"],
  ...["#22D3EE", "#C084FC", "#9CA3AF"],
  ...["#FF3300", "#FF8800", "#FFFF33", "#00AA66", "#88FF77", "#00FFEE", "#0066FF"],
  ...["#EE00FF", "#808080"],
  ...["#F6F3B3", "#C6E09E", "#B2E1E8", "#E8AFCF"],
]);

/** BOOKORBIT_AI_ANNOTATION_COLOR: a #RRGGBB color (upper-cased) outside BookOrbit's palettes. */
function annotationColor(env: NodeJS.ProcessEnv): string {
  const raw = env.BOOKORBIT_AI_ANNOTATION_COLOR?.trim();
  if (!raw) return DEFAULT_AI_ANNOTATION_COLOR;
  const color = raw.toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(color) || BOOKORBIT_PALETTE_COLORS.has(color))
    throw new Error(
      `BOOKORBIT_AI_ANNOTATION_COLOR must be a #RRGGBB color that none of BookOrbit's highlight palettes use, so annotations this MCP creates stay distinguishable (got "${raw}").`,
    );
  return color;
}

/** BOOKORBIT_SESSION_FILE, or sso-session.json in CACHE_DIR. */
export function sessionFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.BOOKORBIT_SESSION_FILE?.trim() ||
    join(cacheDirectory(env), DEFAULT_SESSION_FILE_NAME)
  );
}

/** BookOrbit API key shape: `bok_`, a 43-character base62 secret and a 6-character checksum. */
export const API_KEY_PATTERN = /^bok_[0-9A-Za-z]{49}$/;

/**
 * Build config from environment variables, validating required fields.
 *
 * Exactly one auth method is used. Precedence: `BOOKORBIT_API_KEY`, then
 * `BOOKORBIT_TOKEN`, then the SSO session file (when it exists, is valid
 * for this BOOKORBIT_URL and is not marked rejected), then
 * `BOOKORBIT_USERNAME` + `BOOKORBIT_PASSWORD`. With a session, a configured
 * username and password are kept as the fallback for a session that
 * BookOrbit rejects or that expires while the process runs.
 * The losing methods are not passed to the client and are reported by name.
 * Error messages never include a credential value.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const baseUrl = env.BOOKORBIT_URL?.trim();
  if (!baseUrl) {
    throw new Error("BOOKORBIT_URL is required (e.g. https://bookorbit.example.com).");
  }

  const apiKey = env.BOOKORBIT_API_KEY?.trim() || undefined;
  const username = env.BOOKORBIT_USERNAME?.trim() || undefined;
  const password = env.BOOKORBIT_PASSWORD || undefined;
  const token = env.BOOKORBIT_TOKEN?.trim() || undefined;

  // Sent as `Authorization: Bearer`: a line break or other control character
  // would make Node's Headers fail with an error that quotes the value.
  for (const [name, value] of [
    ["BOOKORBIT_API_KEY", apiKey],
    ["BOOKORBIT_TOKEN", token],
  ] as const)
    if (value && !isHeaderSafe(value))
      throw new Error(
        `${name} contains a character that cannot be sent in an HTTP header (a line break, ` +
          "tab, space, control character or non-ASCII character); copy the value again " +
          "without it. The value is not shown.",
      );
  if (apiKey && !API_KEY_PATTERN.test(apiKey)) {
    throw new Error(
      "BOOKORBIT_API_KEY is not a valid BookOrbit API key: expected bok_ followed by " +
        "49 letters and digits (53 characters). Copy the whole key from BookOrbit.",
    );
  }
  if (token?.startsWith("bok_")) {
    throw new Error(
      "BOOKORBIT_TOKEN holds a BookOrbit API key (bok_...). Set it as BOOKORBIT_API_KEY " +
        "instead; BOOKORBIT_TOKEN is for session JWTs only.",
    );
  }

  const cacheDir = cacheDirectory(env);
  const sessionFile = sessionFilePath(env);
  const present = (names: string[]) => names.filter((name) => env[name]?.trim());
  const passwordVars = ["BOOKORBIT_USERNAME", "BOOKORBIT_PASSWORD"];
  // A blank key usually means a template or secret mount left it empty: warn, then fall back.
  const blankAuthVariables =
    env.BOOKORBIT_API_KEY !== undefined && !apiKey ? ["BOOKORBIT_API_KEY"] : [];
  const sessionName = env.BOOKORBIT_SESSION_FILE?.trim()
    ? "BOOKORBIT_SESSION_FILE"
    : `the SSO session file (${sessionFile})`;
  const pdfExtractTimeoutMs = pdfExtractTimeout(env);
  const readOnly = readOnlyMode(env);
  const base = {
    cacheDir,
    pdfExtractTimeoutMs,
    readOnly,
    annotationColor: annotationColor(env),
    sessionFile,
    blankAuthVariables,
    unknownVariables: unknownVariables(env),
  };

  if (apiKey || token) {
    const sessionExists = readSessionFileSync(sessionFile).status !== "missing";
    const ignored = [
      ...(apiKey ? present(["BOOKORBIT_TOKEN"]) : []),
      ...(sessionExists ? [sessionName] : []),
      ...present(passwordVars),
    ];
    return apiKey
      ? {
          ...base,
          client: { baseUrl, apiKey },
          authMode: "api_key",
          ignoredAuthVariables: ignored,
        }
      : {
          ...base,
          client: { baseUrl, token },
          authMode: "token",
          ignoredAuthVariables: ignored,
        };
  }

  const { session, unusable } = usableSession(sessionFile, baseUrl);
  const sessionNotice = unusable
    ? `bookorbit-mcp: ignoring the SSO session file (${sessionFile}): ${unusable}; run bookorbit-mcp login again.`
    : undefined;
  if (session) {
    // A full username and password stay configured as the fallback for a
    // session BookOrbit rejects; a lone one of the two is ignored.
    const fallback = username && password ? { username, password } : {};
    return {
      ...base,
      client: { baseUrl, session, sessionFile, ...fallback },
      authMode: "sso",
      ignoredAuthVariables: username && password ? [] : present(passwordVars),
    };
  }
  if (!(username && password)) {
    throw new Error(
      unusable
        ? `The SSO session file (${sessionFile}) cannot be used: ${unusable}; run bookorbit-mcp login again, or configure another method.`
        : "Provide BOOKORBIT_API_KEY, a static BOOKORBIT_TOKEN, an SSO session (run bookorbit-mcp login), " +
            "or BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD." +
            (blankAuthVariables.length ? " BOOKORBIT_API_KEY is set but empty." : ""),
    );
  }
  return {
    ...base,
    sessionNotice,
    client: { baseUrl, username, password },
    authMode: "password",
    ignoredAuthVariables: [],
  };
}

/** The session in `path` when it exists, is valid and belongs to `baseUrl`. */
function usableSession(
  path: string,
  baseUrl: string,
): { session?: StoredSession; unusable?: string } {
  const state = readSessionFileSync(path);
  if (state.status === "missing") return {};
  if (state.status === "invalid") return { unusable: state.reason };
  const { session } = state;
  if (session.baseUrl !== normalizeBaseUrl(baseUrl))
    return { unusable: `it belongs to ${session.baseUrl}, not this BOOKORBIT_URL` };
  if (Date.parse(session.refreshTokenExpiresAt) <= Date.now())
    return { unusable: "its refresh token has expired" };
  if (session.rejectedAt)
    return { unusable: `BookOrbit rejected it at ${session.rejectedAt}` };
  return { session };
}

/** Every startup notice for stderr, one line each; names only, never values. */
export function configNotices(config: AppConfig): string[] {
  const notices = config.unknownVariables.map((name) => {
    const meant = likelyMeant(name);
    // Quoted when whitespace is part of the name, so the stray space shows.
    const shown = /\s/.test(name) ? JSON.stringify(name) : name;
    return `bookorbit-mcp: unknown environment variable ${shown} has no effect${meant ? ` (did you mean ${meant}?)` : ""}.`;
  });
  notices.push(
    ...config.blankAuthVariables.map(
      (name) => `bookorbit-mcp: ${name} is set but empty; ignoring it.`,
    ),
  );
  if (config.sessionNotice) notices.push(config.sessionNotice);
  const notice = authNotice(config);
  if (notice) notices.push(notice);
  if (config.readOnly)
    notices.push(
      "bookorbit-mcp: BOOKORBIT_READ_ONLY is set; no write tools are registered.",
    );
  return notices;
}

export interface HttpConfig {
  host: string;
  port: number;
  /** Accepted `Host` values for /mcp, lower-cased; undefined means no Host check. */
  allowedHosts?: string[];
  /** MCP_PUBLIC_URL without a trailing slash; unset means no uploads. */
  publicUrl?: string;
}

/** MCP_PUBLIC_URL: the http(s) address where clients reach this server's /upload route. */
function publicBaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.MCP_PUBLIC_URL?.trim();
  if (!raw) return undefined;
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "MCP_PUBLIC_URL must be an http or https URL without credentials, a query or a fragment (for example https://bookorbit-mcp.example.com).",
    );
  return url.toString().replace(/\/+$/, "");
}

/** A DNS name or IPv4 address, or a bracketed IPv6 address, with an optional port. */
const ALLOWED_HOST_PATTERN = /^(?:\[[0-9a-f:.]+\]|[a-z0-9_.-]+)(?::(\d{1,5}))?$/;

/**
 * Listener settings for HTTP mode (`MCP_HTTP_HOST`, `MCP_HTTP_PORT`) and the
 * optional `MCP_ALLOWED_HOSTS` list (comma-separated `host[:port]`) and
 * `MCP_PUBLIC_URL`.
 */
export function loadHttpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  const host = env.MCP_HTTP_HOST?.trim() || "0.0.0.0";
  const rawPort = env.MCP_HTTP_PORT?.trim() || "8000";
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) {
    throw new Error(
      `MCP_HTTP_PORT must be an integer from 1 to 65535 (got "${rawPort}").`,
    );
  }
  const allowedHosts = (env.MCP_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of allowedHosts) {
    const match = ALLOWED_HOST_PATTERN.exec(entry);
    const entryPort = match?.[1] === undefined ? 1 : Number(match[1]);
    if (!match || entryPort < 1 || entryPort > 65535)
      throw new Error(
        `MCP_ALLOWED_HOSTS entries must be host or host:port, comma-separated (got "${entry}").`,
      );
  }
  const publicUrl = publicBaseUrl(env);
  return {
    host,
    port,
    ...(allowedHosts.length ? { allowedHosts } : {}),
    ...(publicUrl ? { publicUrl } : {}),
  };
}

const AUTH_VARIABLE: Record<AuthMode, string> = {
  api_key: "BOOKORBIT_API_KEY",
  token: "BOOKORBIT_TOKEN",
  sso: "the SSO session file",
  password: "BOOKORBIT_USERNAME/BOOKORBIT_PASSWORD",
};

/** A stderr notice when lower-precedence auth variables are set; names only, never values. */
export function authNotice(config: AppConfig): string | undefined {
  if (config.authMode === "sso" && config.client.password)
    return (
      "bookorbit-mcp: authenticating with the SSO session file; BOOKORBIT_USERNAME and " +
      "BOOKORBIT_PASSWORD are used only if BookOrbit rejects the session or it expires."
    );
  if (!config.ignoredAuthVariables.length) return undefined;
  return (
    `bookorbit-mcp: authenticating with ${AUTH_VARIABLE[config.authMode]}; ` +
    `ignoring ${config.ignoredAuthVariables.join(", ")}.`
  );
}
