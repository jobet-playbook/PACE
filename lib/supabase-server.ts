/**
 * Service-role Supabase client for server code only (server components,
 * route handlers, server actions). Never import this from a "use client" file:
 * the service-role key bypasses RLS, and the 010 metric functions are granted
 * to service_role only.
 *
 * Returns null when the env vars are missing, so pages can render an empty
 * state instead of crashing in a checkout without credentials.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js"

let client: SupabaseClient | null | undefined

export function getServiceSupabase(): SupabaseClient | null {
  if (typeof window !== "undefined") {
    throw new Error("getServiceSupabase() must only run on the server")
  }
  if (client !== undefined) return client
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  client = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null
  return client
}
