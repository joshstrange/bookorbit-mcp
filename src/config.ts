import { homedir } from "node:os";
import { join } from "node:path";
import type { ClientConfig } from "./bookorbit-client.js";

export type AuthMode = "api_key" | "token" | "password";

export interface AppConfig {
  client: ClientConfig;
  cacheDir: string;
  /** The one auth method in use; see `loadConfig` for the precedence. */
  authMode: AuthMode;
  /** Configured auth variables that lose to a higher-precedence method (names only). */
  ignoredAuthVariables: string[];
  /** Auth variables that are set but blank, and therefore ignored (names only). */
  blankAuthVariables: string[];
}

/** BookOrbit API key shape: `bok_`, a 43-character base62 secret and a 6-character checksum. */
export const API_KEY_PATTERN = /^bok_[0-9A-Za-z]{49}$/;

/**
 * Build config from environment variables, validating required fields.
 *
 * Exactly one auth method is used. Precedence: `BOOKORBIT_API_KEY`, then
 * `BOOKORBIT_TOKEN`, then `BOOKORBIT_USERNAME` + `BOOKORBIT_PASSWORD`. The
 * losing variables are not passed to the client and are reported by name.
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

  const cacheDir = env.CACHE_DIR?.trim() || join(homedir(), ".cache", "bookorbit-mcp");
  const present = (names: string[]) => names.filter((name) => env[name]?.trim());
  const passwordVars = ["BOOKORBIT_USERNAME", "BOOKORBIT_PASSWORD"];
  // A blank key usually means a template or secret mount left it empty: warn, then fall back.
  const blankAuthVariables =
    env.BOOKORBIT_API_KEY !== undefined && !apiKey ? ["BOOKORBIT_API_KEY"] : [];

  if (apiKey) {
    return {
      client: { baseUrl, apiKey },
      cacheDir,
      authMode: "api_key",
      ignoredAuthVariables: present(["BOOKORBIT_TOKEN", ...passwordVars]),
      blankAuthVariables,
    };
  }
  if (token) {
    return {
      client: { baseUrl, token },
      cacheDir,
      authMode: "token",
      ignoredAuthVariables: present(passwordVars),
      blankAuthVariables,
    };
  }
  if (!(username && password)) {
    throw new Error(
      "Provide BOOKORBIT_API_KEY, or BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD, " +
        "or a static BOOKORBIT_TOKEN." +
        (blankAuthVariables.length ? " BOOKORBIT_API_KEY is set but empty." : ""),
    );
  }
  return {
    client: { baseUrl, username, password },
    cacheDir,
    authMode: "password",
    ignoredAuthVariables: [],
    blankAuthVariables,
  };
}

/** Every startup notice for stderr, one line each; names only, never values. */
export function configNotices(config: AppConfig): string[] {
  const notices = config.blankAuthVariables.map(
    (name) => `bookorbit-mcp: ${name} is set but empty; ignoring it.`,
  );
  const notice = authNotice(config);
  if (notice) notices.push(notice);
  return notices;
}

export interface HttpConfig {
  host: string;
  port: number;
  /** Accepted `Host` values for /mcp, lower-cased; undefined means no Host check. */
  allowedHosts?: string[];
}

/** A DNS name or IPv4 address, or a bracketed IPv6 address, with an optional port. */
const ALLOWED_HOST_PATTERN = /^(?:\[[0-9a-f:.]+\]|[a-z0-9_.-]+)(?::(\d{1,5}))?$/;

/**
 * Listener settings for HTTP mode (`MCP_HTTP_HOST`, `MCP_HTTP_PORT`) and the
 * optional `MCP_ALLOWED_HOSTS` list (comma-separated `host[:port]`).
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
  return { host, port, ...(allowedHosts.length ? { allowedHosts } : {}) };
}

const AUTH_VARIABLE: Record<AuthMode, string> = {
  api_key: "BOOKORBIT_API_KEY",
  token: "BOOKORBIT_TOKEN",
  password: "BOOKORBIT_USERNAME/BOOKORBIT_PASSWORD",
};

/** A stderr notice when lower-precedence auth variables are set; names only, never values. */
export function authNotice(config: AppConfig): string | undefined {
  if (!config.ignoredAuthVariables.length) return undefined;
  return (
    `bookorbit-mcp: authenticating with ${AUTH_VARIABLE[config.authMode]}; ` +
    `ignoring ${config.ignoredAuthVariables.join(", ")}.`
  );
}
