import { createHash, randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { BookOrbitClient } from "./bookorbit-client.js";
import { sessionFilePath } from "./config.js";
import { SessionStore, type StoredSession } from "./session-store.js";

export interface LoginOptions {
  /** The provider slug; required when the server has several. */
  provider?: string;
  /** Default: BOOKORBIT_URL + /oauth2-callback, BookOrbit's web callback. */
  redirectUri?: string;
}

export interface LoginIO {
  log(line: string): void;
  prompt(question: string): Promise<string>;
}

/** How long the pasted redirect is awaited; BookOrbit's OIDC state lives five minutes. */
export const LOGIN_PROMPT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CODE_CHARS = 2048;

export const LOGIN_USAGE = `Usage: bookorbit-mcp login [--provider <slug>] [--redirect-uri <uri>]

Sign in to BOOKORBIT_URL with SSO (OIDC) and save a native session to
BOOKORBIT_SESSION_FILE (default: CACHE_DIR/sso-session.json, mode 0600).
Open the printed URL, sign in, then paste the address your browser ends up
on (or just its code). BookOrbit's page there will say it cannot finish the
sign-in; that is expected, because this command finishes it instead.

  --provider <slug>     The SSO provider, when the server has several.
  --redirect-uri <uri>  Default: BOOKORBIT_URL/oauth2-callback. It must be
                        BookOrbit's APP_URL + /oauth2-callback, or its native
                        bookorbit://oauth2-callback, and allowed by the IdP.`;

/** Parse `login` arguments. */
export function parseLoginArgs(argv: string[]): LoginOptions & { help?: boolean } {
  const options: LoginOptions & { help?: boolean } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    const match = /^--(provider|redirect-uri)(?:=(.*))?$/.exec(arg);
    if (!match) throw new Error(`Unknown option ${arg}. ${LOGIN_USAGE.split("\n")[0]}`);
    const value = match[2] ?? argv[++i];
    if (!value || value.startsWith("--")) throw new Error(`--${match[1]} needs a value.`);
    if (match[1] === "provider") options.provider = value;
    else options.redirectUri = value;
  }
  return options;
}

/**
 * The redirect URI sent to the IdP and to BookOrbit. BookOrbit accepts only
 * its APP_URL + /oauth2-callback (any query) or its exact native redirect
 * URI (`bookorbit://oauth2-callback` by default), so anything else is
 * refused here rather than after the user signs in.
 */
export function resolveRedirectUri(raw: string | undefined, baseUrl: string): string {
  const value = raw?.trim() || `${baseUrl}/oauth2-callback`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`The redirect URI "${value}" is not a valid URI.`);
  }
  if (url.username || url.password || url.hash)
    throw new Error("The redirect URI must not contain credentials or a fragment.");
  if (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.pathname !== "/oauth2-callback"
  )
    throw new Error(
      `The redirect URI must be BookOrbit's APP_URL followed by /oauth2-callback, or its ` +
        `native bookorbit://oauth2-callback; BookOrbit refuses others (got ${value}).`,
    );
  return value;
}

/**
 * The authorization code from what the user pasted: the whole redirect URL
 * (checked for an IdP error, and for exactly our state and one code) or the
 * bare code.
 */
export function parseCallback(input: string, state: string): string {
  const value = input.trim();
  if (!value) throw new Error("Nothing was pasted; run bookorbit-mcp login again.");
  if (!value.includes("?") && !value.includes("://")) {
    if (/\s/.test(value) || value.length > MAX_CODE_CHARS)
      throw new Error(
        "The pasted text is neither the redirect URL nor an authorization code.",
      );
    return value;
  }
  let params: URLSearchParams;
  try {
    params = new URL(value, "https://redirect.invalid").searchParams;
  } catch {
    throw new Error("The pasted redirect URL could not be parsed.");
  }
  const error = params.get("error");
  if (error)
    throw new Error(
      `Sign-in failed at the provider: ${error}${params.get("error_description") ? `: ${params.get("error_description")}` : ""}.`,
    );
  const states = params.getAll("state");
  if (states.length !== 1 || states[0] !== state)
    throw new Error(
      "The pasted redirect's state does not match this sign-in; run bookorbit-mcp login again.",
    );
  const codes = params.getAll("code");
  if (codes.length !== 1 || !codes[0] || codes[0].length > MAX_CODE_CHARS)
    throw new Error("The pasted redirect must contain exactly one code.");
  return codes[0];
}

/**
 * Native SSO enrollment: choose the provider, get a one-use state from
 * BookOrbit, print the IdP authorization URL (PKCE S256 and a nonce), take
 * the pasted redirect, exchange the code with clientKind "native", and save
 * the session. Tokens are never printed.
 */
export async function ssoLogin(
  client: BookOrbitClient,
  store: SessionStore,
  options: LoginOptions,
  io: LoginIO,
): Promise<StoredSession> {
  const baseUrl = client.baseUrl;
  const providers = (await client.listOidcProviders()).filter((p) => p.enabled);
  const slugs = providers.map((p) => p.slug).join(", ");
  if (!providers.length)
    throw new Error(`${baseUrl} has no enabled SSO (OIDC) provider.`);
  const provider = options.provider
    ? providers.find((p) => p.slug === options.provider)
    : providers.length === 1
      ? providers[0]
      : undefined;
  if (!provider)
    throw new Error(
      options.provider
        ? `No enabled SSO provider "${options.provider}"; choose one of: ${slugs}.`
        : `This server has several SSO providers; choose one with --provider: ${slugs}.`,
    );
  const redirectUri = resolveRedirectUri(options.redirectUri, baseUrl);

  const { state, authorizationEndpoint } = await client.createOidcState(provider.slug);
  let authorization: URL;
  try {
    authorization = new URL(authorizationEndpoint);
  } catch {
    throw new Error(
      "BookOrbit returned no usable authorization endpoint; check the provider's issuer URI.",
    );
  }
  if (
    authorization.protocol !== "https:" ||
    authorization.username ||
    authorization.password
  )
    throw new Error(
      "The provider's authorization endpoint must be an HTTPS URL without credentials.",
    );
  const verifier = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: provider.clientId,
    redirect_uri: redirectUri,
    scope: provider.scopes,
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }))
    authorization.searchParams.set(key, value);

  io.log(`Sign in to ${baseUrl} with ${provider.displayName || provider.slug}:`);
  io.log("");
  io.log(authorization.href);
  io.log("");
  io.log(
    `Open the URL, sign in, and copy the address you end up on (${redirectUri}?code=...). ` +
      "A BookOrbit error page there is expected. You have five minutes.",
  );
  const code = parseCallback(
    await io.prompt("Paste the redirect URL (or the code): "),
    state,
  );
  const login = await client.completeOidcLogin({
    code,
    codeVerifier: verifier,
    redirectUri,
    nonce,
    state,
    clientKind: "native",
    deviceLabel: "bookorbit-mcp",
  });
  const session: StoredSession = {
    version: 1,
    baseUrl,
    userId: login.user.id,
    username: login.user.username ?? null,
    sessionId: login.sessionId,
    accessToken: login.accessToken,
    accessTokenExpiresAt: login.accessTokenExpiresAt,
    refreshToken: login.refreshToken,
    refreshTokenExpiresAt: login.refreshTokenExpiresAt,
    savedAt: new Date().toISOString(),
  };
  if ((await store.read()).status !== "missing")
    io.log(
      `Replacing the session in ${store.path}. The old session stays valid in BookOrbit ` +
        "until it expires; revoke it under BookOrbit's account sessions if you no longer need it.",
    );
  await store.save(session);
  io.log(
    `Signed in as ${session.username ?? "user"} (user ${session.userId}). ` +
      `Session saved to ${store.path}.`,
  );
  return session;
}

/** `bookorbit-mcp login` / `node dist/login.js`; returns the exit code. */
export async function runLoginCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const readline = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const options = parseLoginArgs(argv);
    if (options.help) {
      console.error(LOGIN_USAGE);
      return 0;
    }
    const baseUrl = env.BOOKORBIT_URL?.trim();
    if (!baseUrl)
      throw new Error("BOOKORBIT_URL is required (e.g. https://bookorbit.example.com).");
    const store = new SessionStore(sessionFilePath(env));
    await ssoLogin(new BookOrbitClient({ baseUrl }), store, options, {
      log: (line) => console.error(line),
      prompt: async (question) => {
        try {
          return await readline.question(question, {
            signal: AbortSignal.timeout(LOGIN_PROMPT_TIMEOUT_MS),
          });
        } catch (error) {
          if ((error as Error)?.name === "AbortError")
            throw new Error("Timed out waiting for the redirect URL.", { cause: error });
          throw error;
        }
      },
    });
    for (const name of ["BOOKORBIT_API_KEY", "BOOKORBIT_TOKEN"])
      if (env[name]?.trim())
        console.error(`Note: ${name} is set and takes precedence over the SSO session.`);
    console.error(
      "A server already using this session file picks it up at its next token refresh; " +
        "otherwise restart the server.",
    );
    return 0;
  } catch (error) {
    console.error(`bookorbit-mcp login: ${(error as Error).message}`);
    return 1;
  } finally {
    readline.close();
  }
}
