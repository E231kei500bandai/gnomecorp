import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import type { CategoryModel, RuleModel, StationModel } from "@/generated/prisma/models";
import { isValidTimeZone } from "./time";

/**
 * The station and everything the scheduler reads off it, loaded in one place.
 *
 * The compiler, the publisher and every admin surface need the same three things:
 * the station row, its rotation categories and its rule rows. Loading them
 * separately is how a compile ends up running against one station's rules and
 * another station's categories, which is invisible in the output and impossible to
 * reproduce. One loader, one snapshot, passed down.
 *
 * Deliberately not cached. This is read once per compiled hour, and a stale
 * talkoverChance or separation window silently airs the wrong station for as long
 * as the cache lives.
 */

export interface StationContext {
  station: StationModel;
  categories: CategoryModel[];
  /** Categories keyed by code, which is what a ClockPosition stores. */
  categoryByCode: Map<string, CategoryModel>;
  rules: RuleModel[];
}

export class StationNotFound extends Error {
  constructor(ref: string) {
    super(`radio: no station for ${ref}`);
    this.name = "StationNotFound";
  }
}

/** The slug the worker and the routes default to when nothing else names a station. */
export function defaultStationSlug(env: NodeJS.ProcessEnv = process.env): string {
  return env.RADIO_STATION_SLUG || "gnomeradio";
}

async function build(station: StationModel | null, ref: string): Promise<StationContext> {
  if (!station) throw new StationNotFound(ref);
  if (!isValidTimeZone(station.timezone)) {
    // Failing here beats compiling a day of log against a silently substituted UTC:
    // the grid would be right, the air would be wrong, and nothing would say so.
    throw new Error(`radio: station ${station.slug} has an unknown timezone: ${station.timezone}`);
  }

  const [categories, rules] = await Promise.all([
    prisma.category.findMany({ where: { stationId: station.id }, orderBy: { sortOrder: "asc" } }),
    prisma.rule.findMany({
      where: { stationId: station.id, enabled: true },
      orderBy: { sortOrder: "asc" },
    }),
  ]);

  return {
    station,
    categories,
    categoryByCode: new Map(categories.map((c) => [c.code, c])),
    rules,
  };
}

export async function loadStationById(id: string): Promise<StationContext> {
  return build(await prisma.station.findUnique({ where: { id } }), `id ${id}`);
}

export async function loadStationBySlug(slug: string): Promise<StationContext> {
  return build(await prisma.station.findUnique({ where: { slug } }), `slug ${slug}`);
}

export async function loadStation(ref: { id?: string; slug?: string }): Promise<StationContext> {
  if (ref.id) return loadStationById(ref.id);
  if (ref.slug) return loadStationBySlug(ref.slug);
  return loadStationBySlug(defaultStationSlug());
}

/** True when the station is off air. Callers substitute the evergreen loop. */
export function isStationActive(station: StationModel): boolean {
  return station.status === "ACTIVE";
}
