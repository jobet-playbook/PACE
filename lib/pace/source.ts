/**
 * Where the dashboard's SQL functions run. Server-only.
 *
 * Production (and the default): the hosted Supabase database through the
 * service-role client, `supabase.rpc(fn, args)`.
 *
 * Local development can set PACE_DATA_SOURCE (ignored when NODE_ENV is
 * production) to run the same functions in an in-memory PGlite database built
 * from migrations 009 + 010:
 *   fixture         seeded with lib/pace/dev-seed.ts, roster empty (like prod today)
 *   fixture-roster  same, plus a pace_people roster (PH vs US teams)
 *   empty           no rows at all, to check the empty states
 */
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

/** Call one of the 010 functions and return its rows. Undefined args are left out (SQL default). */
export async function rpc<T extends Row = Row>(fn: string, args: Args = {}): Promise<T[]> {
  if (!FN.test(fn)) throw new Error(`Unknown PACE function ${fn}`)
  const clean = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined))
  const kind = dataSourceKind()
  if (kind === "none") return []
  if (kind === "supabase") {
    const { data, error } = await getServiceSupabase()!.rpc(fn, clean)
    if (error) throw new Error(`${fn}: ${error.message}`)
    return (data ?? []) as T[]
  }
  const { devQuery } = await import("./pglite-dev")
  return (await devQuery(kind, fn, clean)) as T[]
}
