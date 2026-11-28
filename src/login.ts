#!/usr/bin/env node
import { loadDotEnv } from "./env-file.js";
import { runLoginCli } from "./sso-login.js";

/** `node dist/login.js [--provider <slug>] [--redirect-uri <uri>]`: SSO sign-in. */
loadDotEnv();
process.exitCode = await runLoginCli(process.argv.slice(2));
