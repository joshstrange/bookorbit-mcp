import { z } from "zod";

/**
 * Metadata-provider key syntax, audited against BookOrbit v3.10.0
 * `packages/types/src/metadata-fetch.ts` (`isMetadataProviderKeySyntax`).
 */
export const BUILT_IN_METADATA_PROVIDERS = [
  "google",
  "goodreads",
  "amazon",
  "hardcover",
  "openLibrary",
  "itunes",
  "audible",
  "audnexus",
  "librofm",
  "comicvine",
  "ranobedb",
  "kobo",
] as const;
/** Admin-registered providers: 2–32 characters, lowercase letters, digits and hyphens. */
const EXTERNAL_PROVIDER_KEY = /^[a-z][a-z0-9-]{1,31}$/;
/** Keys an external provider may not take (compared lowercased, as upstream does). */
const RESERVED_PROVIDER_KEYS = new Set([
  ...BUILT_IN_METADATA_PROVIDERS.map((key) => key.toLowerCase()),
  "googlebooks",
  "duckduckgo",
  "any",
  "all",
  "none",
  "auto",
  "autofill",
  "fetched",
  "file",
  "manual",
  "custom",
  "unknown",
  "builtin",
  "external",
]);

/** A built-in key or one an external provider could have; says nothing about registration. */
export function isMetadataProviderKey(key: unknown): key is string {
  return (
    typeof key === "string" &&
    ((BUILT_IN_METADATA_PROVIDERS as readonly string[]).includes(key) ||
      (EXTERNAL_PROVIDER_KEY.test(key) && !RESERVED_PROVIDER_KEYS.has(key)))
  );
}

export const PROVIDER_KEY_DESCRIPTION =
  `Built-in keys: ${BUILT_IN_METADATA_PROVIDERS.join(", ")}. ` +
  "External providers registered on the server use lowercase keys of 2–32 letters, digits " +
  "and hyphens (LubimyCzytac now runs as the external lubimyczytac; Aladin is closed).";

export const metadataProviderKeySchema = z
  .string()
  .refine(isMetadataProviderKey, "Unknown metadata provider key");
