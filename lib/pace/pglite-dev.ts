/**
 * Development-only PGlite database for PACE_DATA_SOURCE=fixture|fixture-roster|empty.
 * Builds migrations 009 + 010 + 012 in memory (same harness as database/tests) and,
 * for the fixture modes, loads lib/pace/dev-seed.ts. One instance per mode,
 * kept on globalThis so hot reloads don't rebuild it.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { PGlite } from "@electric-sql/pglite"
import { devSeedSql } from "./dev-seed"
import type { Row } from "./source"

type Mode = "fixture" | "fixture-roster" | "empty"
const g = globalThis as unknown as { __paceDevDb?: Partial<Record<Mode, Promise<PGlite>>> }

async function build(mode: Mode): Promise<PGlite> {
  const { PGlite, types } = await import("@electric-sql/pglite")
  const { btree_gist } = await import("@electric-sql/pglite/contrib/btree_gist")
  const asText = (v: string) => v
  // Match what PostgREST returns: numbers as numbers, timestamps and dates as strings.
  const db = await PGlite.create({
    extensions: { btree_gist },
    parsers: {
      [types.NUMERIC]: (v: string) => Number(v),
      [types.INT8]: (v: string) => Number(v),
      [types.TIMESTAMPTZ]: (v: string) => new Date(v).toISOString(),
      [types.TIMESTAMP]: asText,
      [types.DATE]: asText,
    },
  })
  const dir = join(process.cwd(), "database", "migrations")
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `)
  await db.exec(readFileSync(join(dir, "009_raw_jira_schema.sql"), "utf8"))
  await db.exec(readFileSync(join(dir, "010_pace_metric_views.sql"), "utf8"))
  await db.exec(readFileSync(join(dir, "012_stage_trends.sql"), "utf8"))
  if (mode !== "empty") await db.exec(devSeedSql(new Date(), { roster: mode === "fixture-roster" }))
  return db
}

export async function devQuery(mode: Mode, fn: string, args: Record<string, unknown>): Promise<Row[]> {
  if (process.env.NODE_ENV === "production") throw new Error("PGlite dev data is not available in production")
  g.__paceDevDb ??= {}
  const db = await (g.__paceDevDb[mode] ??= build(mode))
  const keys = Object.keys(args)
  if (keys.some((k) => !/^p_[a-z_]+$/.test(k))) throw new Error(`Bad argument name for ${fn}`)
  const named = keys.map((k, i) => `${k} => $${i + 1}`).join(", ")
  const res = await db.query<Row>(`select * from public.${fn}(${named})`, keys.map((k) => args[k]))
  return res.rows
}
