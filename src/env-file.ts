import { existsSync } from "node:fs";
import { join } from "node:path";

/** Load a local .env for convenience when running directly (best-effort). */
export function loadDotEnv(): void {
  const path = join(process.cwd(), ".env");
  if (!existsSync(path)) return;
  try {
    (process as NodeJS.Process & { loadEnvFile?: (p: string) => void }).loadEnvFile?.(
      path,
    );
  } catch {
    // ignore malformed/absent .env
  }
}
