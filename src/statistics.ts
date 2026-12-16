import type { LibraryStatKind, UserStatKind } from "./types.js";

/** Optional inputs of `get_reading_statistic` beyond `kind` and `libraryIds`. */
export interface UserStatOptions {
  period?: string;
  day?: string;
  stage?: string;
  medium?: string;
  year?: number;
  week?: number;
}
type UserStatInput = keyof UserStatOptions;

/**
 * The route of each personal statistic and the inputs it takes. BookOrbit
 * answers 400 to a query parameter a route does not declare.
 */
const USER_STAT_ROUTES: Record<
  UserStatKind,
  { path: string; inputs: readonly UserStatInput[]; required?: UserStatInput }
> = {
  "reading-year": { path: "reading-year", inputs: ["period"] },
  "reading-calendar": { path: "reading-calendar", inputs: ["period"] },
  "reading-day": { path: "reading-day", inputs: ["day"], required: "day" },
  "reading-rhythm": { path: "reading-rhythm", inputs: ["period"] },
  nightstand: { path: "nightstand", inputs: [] },
  "finished-books": { path: "finished-books", inputs: ["period"] },
  "genre-hours": { path: "genre-hours", inputs: ["period"] },
  "where-you-stop": { path: "where-you-stop", inputs: ["period"] },
  "stopped-books": {
    path: "where-you-stop/books",
    inputs: ["period", "stage", "medium"],
    required: "stage",
  },
  "session-length": { path: "session-length", inputs: ["period"] },
  "session-timeline": { path: "session-timeline", inputs: ["year", "week"] },
};

/** The path and query parameters of one personal statistic; refuses an input it does not take. */
export function userStatRequest(
  kind: UserStatKind,
  opts: UserStatOptions = {},
): { path: string; params: Array<[string, string]> } {
  const route = USER_STAT_ROUTES[kind];
  const given = (Object.keys(opts) as UserStatInput[]).filter((key) => opts[key] != null);
  const extra = given.find((key) => !route.inputs.includes(key));
  if (extra)
    throw new Error(
      `${kind} does not take ${extra}; it takes ${route.inputs.join(", ") || "only libraryIds"}`,
    );
  if (route.required && opts[route.required] == null)
    throw new Error(`${kind} requires ${route.required}`);
  if (kind === "reading-day")
    return { path: `${route.path}/${encodeURIComponent(opts.day!)}`, params: [] };
  return { path: route.path, params: given.map((key) => [key, String(opts[key])]) };
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRow) : []);

/** Drop the cover cache fields, which no tool can use. */
function withoutCovers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCovers);
  if (!isRow(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "coverVersion" && key !== "hasCover")
      .map(([key, entry]) => [key, withoutCovers(entry)]),
  );
}

/**
 * Each series' 24-position ladder, cut to the numbers missing from it. BookOrbit counts no
 * gaps when numbering restarts (comic volumes), though the ladder still has missing slots;
 * without their volume those numbers would mislead, so they are not listed.
 */
function shapeSeries(data: Row): Row {
  return {
    ...data,
    series: rows(data.series).map(({ ladder, truncated, ...series }) => {
      const missing = rows(ladder)
        .filter((slot) => slot.status === "missing")
        .map((slot) => slot.index);
      if (series.missingCount === 0 && missing.length) {
        const { missingCount: _, ...rest } = series;
        return { ...rest, missingUnknown: true };
      }
      return { ...series, missing, missingTruncated: truncated };
    }),
  };
}

/** Only periods with books, as months or summed into years. BookOrbit lists up to 1,200 months. */
function shapeGrowth(data: Row, granularity: "monthly" | "yearly"): Row {
  const { months, ...rest } = data;
  const added = rows(months).filter((month) => month.added !== 0);
  if (granularity === "monthly") return { ...rest, months: added };
  const years = new Map<string, { year: number; added: number; byFormat: number[] }>();
  for (const month of added) {
    const key = String(month.month).slice(0, 4);
    const year = years.get(key) ?? { year: Number(key), added: 0, byFormat: [] };
    year.added += Number(month.added);
    (month.byFormat as number[]).forEach((count, i) => {
      year.byFormat[i] = (year.byFormat[i] ?? 0) + count;
    });
    years.set(key, year);
  }
  return { ...rest, years: [...years.values()] };
}

export function shapeLibraryStatistic(
  kind: LibraryStatKind,
  data: unknown,
  granularity: "monthly" | "yearly" = "monthly",
): unknown {
  if (!isRow(data)) return data;
  if (kind === "library-series") return shapeSeries(data);
  if (kind === "library-growth") return shapeGrowth(data, granularity);
  return withoutCovers(data);
}

const FINISHED_BOOKS_SHOWN = 100;

/** Seconds per value of `key`, most first. */
function secondsBy(parts: Row[], key: string): Record<string, number> {
  const totals = new Map<string, number>();
  for (const part of parts) {
    const name = String(part[key]);
    totals.set(name, (totals.get(name) ?? 0) + Number(part.seconds));
  }
  return Object.fromEntries([...totals].sort(([, a], [, b]) => b - a));
}

export function shapeUserStatistic(kind: UserStatKind, data: unknown): unknown {
  if (!isRow(data)) return data;
  if (kind === "reading-calendar") {
    // One entry per day, device, medium and format upstream: total them instead.
    const { parts, ...rest } = data;
    const all = rows(parts);
    return {
      ...rest,
      secondsByDevice: secondsBy(all, "device"),
      secondsByMedium: secondsBy(all, "medium"),
      secondsByFormat: secondsBy(all, "format"),
    };
  }
  if (kind === "finished-books") {
    const books = rows(data.books);
    return withoutCovers({
      ...data,
      books: books.slice(0, FINISHED_BOOKS_SHOWN),
      truncated: data.truncated === true || books.length > FINISHED_BOOKS_SHOWN,
    });
  }
  return withoutCovers(data);
}
