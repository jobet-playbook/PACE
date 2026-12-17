/**
 * Where the dashboard's SQL functions run. Server-only.
 *
 * Production (and the default): the hosted Supabase database through the
 * service-role client, `supabase.rpc(fn, args)`.
 *
 * Local development can set PACE_DATA_SOURCE (ignored when NODE_ENV is
 * production) to run the same functions in an in-memory PGlite database built
 * from migrations 009 + 010 + 012:
 *   fixture         seeded with lib/pace/dev-seed.ts, roster empty (like prod today)
 *   fixture-roster  same, plus a pace_people roster (PH vs US teams)
 *   empty           no rows at all, to check the empty states
 *
 * Supabase results are cached server-side for RPC_CACHE_SECONDS (Next's data
 * cache via unstable_cache), keyed on the function name and its arguments, so
 * tab switches and re-renders reuse them. Numbers can therefore be up to that
 * old; the derived views behind them only change when an n8n sync finishes
 * (migration 011). Callers that pass timestamps should round them (see
 * windowEnd in lib/pace/qa.ts) so the keys repeat. Errors are not cached.
 * The dev PGlite sources are not cached: they run in-process and their rows
 * (Date objects) would not survive the cache's JSON round trip.
 */
import { unstable_cache } from "next/cache"
import { getServiceSupabase } from "@/lib/supabase-server"

export type Args = Record<string, string | number | boolean | null | undefined>
export type Row = Record<string, unknown>

export type DataSourceKind = "supabase" | "fixture" | "fixture-roster" | "empty" | "none"

export function dataSourceKind(): DataSourceKind {
  const dev = process.env.PACE_DATA_SOURCE
  if (process.env.NODE_ENV !== "production" && (dev === "fixture" || dev === "fixture-roster" || dev === "empty")) {
    return dev
  }
  return getServiceSupabase() ? "supabase" : "none"
}

const FN = /^pace_[a-z0-9_]+$/

export const RPC_CACHE_SECONDS = 300

const supabaseRpc = unstable_cache(
  async (fn: string, args: Args): Promise<Row[]> => {
    const { data, error } = await getServiceSupabase()!.rpc(fn, args)
    if (error) throw new Error(`${fn}: ${error.message}`)
    return (data ?? []) as Row[]
  },
  ["pace-rpc-v1"],
  { revalidate: RPC_CACHE_SECONDS, tags: ["pace-rpc"] },
)

/** Call one of the 010 functions and return its rows. Undefined args are left out (SQL default). */
export async function rpc<T extends Row = Row>(fn: string, args: Args = {}): Promise<T[]> {
  if (!FN.test(fn)) throw new Error(`Unknown PACE function ${fn}`)
  const clean = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined))
  const kind = dataSourceKind()
  if (kind === "none") return []
  if (kind === "supabase") return (await supabaseRpc(fn, clean)) as T[]
  const { devQuery } = await import("./pglite-dev")
  return (await devQuery(kind, fn, clean)) as T[]
}
