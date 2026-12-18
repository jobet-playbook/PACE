import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createFrontClient } from '@/lib/front-client'
import { processSupport } from '@/lib/support-workflow'
import { writeSupportToDb, getLastSyncedAt, mergeSupportIncremental } from '@/lib/support-metrics-db'
import { cachePool } from '@/lib/cache-pool'
import { isCronAuthorized } from '@/lib/cron-auth'

// Vercel stops the function at 300s.
export const maxDuration = 300

// A full sync fetches every conversation in the window (hundreds, at Front's
// rate limit) and takes longer than maxDuration, so the daily cron stays
// incremental for as long as the last sync is inside the window. One day of
// conversations takes about 100s; a backlog of more than 2-3 days, or a full
// sync, has to be run outside Vercel, e.g. against `next dev` started with
// `vercel env run -e production`, then POST ?mode=full with CRON_SECRET.
const INCREMENTAL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000 // 7 days, the report window

/**
 * POST /api/support-metrics/sync?mode=full|incremental
 *
 * Incremental (default): only fetch conversations archived since last sync,
 *   merge into existing DB data, recompute agent stats.
 * Full: re-fetch everything (7-day window), replace all DB data.
 *
 * Called by Vercel cron (GET with auth header delegates here).
 */
export async function POST(request: NextRequest) {
  // ── Auth ──────────────────────────────────────────────────────────────────
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json({ error: 'Supabase credentials not configured' }, { status: 500 })
  }

  const frontToken = process.env.FRONT_API_TOKEN
  if (!frontToken) {
    return NextResponse.json({ error: 'Front API credentials not configured' }, { status: 500 })
  }

  const inboxIds = (process.env.FRONT_INBOX_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean)
  if (inboxIds.length === 0) {
    return NextResponse.json({ error: 'FRONT_INBOX_IDS not configured' }, { status: 500 })
  }

  const { searchParams } = new URL(request.url)
  const days = parseInt(searchParams.get('days') ?? '7', 10)
  const inbox = searchParams.get('inbox') ?? inboxIds[0]
  const forceMode = searchParams.get('mode') // 'full' | 'incremental' | null

  try {
    const supabase = createClient(supabaseUrl, supabaseKey)
    const client = createFrontClient()
    const cacheKey = `support-metrics:live:${days}:${inbox}`

    // Decide: incremental or full
    let useIncremental = forceMode !== 'full'
    let lastSync: Awaited<ReturnType<typeof getLastSyncedAt>> = null

    if (useIncremental) {
      lastSync = await getLastSyncedAt(supabase)
      // Fall back to full if no previous sync or too old
      if (!lastSync || (Date.now() - lastSync.lastSyncedAt.getTime()) > INCREMENTAL_MAX_AGE_MS) {
        useIncremental = false
        console.log('🔄 [Support Sync] No recent sync found — doing full fetch')
      }
    }

    if (useIncremental && lastSync) {
      // ── Incremental sync ─────────────────────────────────────────────────
      const sinceUnix = Math.floor(lastSync.lastSyncedAt.getTime() / 1000)
      console.log(`🔄 [Support Sync] Incremental since ${lastSync.lastSyncedAt.toISOString()}`)

      const data = await processSupport(client, inbox, days, {
        skipEvents: true,
        sinceTimestamp: sinceUnix,
      })

      // Merges new conversations (if any), drops ones that fell out of the
      // window, and recomputes the report totals.
      await mergeSupportIncremental(supabase, lastSync.reportId, data.issues, days)

      await cachePool.clear(cacheKey)
      return NextResponse.json({
        success: true,
        mode: 'incremental',
        synced_at: new Date().toISOString(),
        new_conversations: data.issues.length,
      })
    } else {
      // ── Full sync ────────────────────────────────────────────────────────
      console.log('🔄 [Support Sync] Full fetch starting')
      const data = await processSupport(client, inbox, days, { skipEvents: true })

      await writeSupportToDb(supabase, data)
      await cachePool.clear(cacheKey)

      return NextResponse.json({
        success: true,
        mode: 'full',
        synced_at: new Date().toISOString(),
        stats: {
          total_tickets_resolved: data.total_tickets_resolved,
          agents: data.by_agent.length,
          avg_cycle_time: data.overall.avg_cycle_time,
        },
      })
    }
  } catch (error) {
    console.error('❌ [Support Sync] Error:', error)
    return NextResponse.json(
      { error: 'Sync failed', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

/**
 * GET /api/support-metrics/sync
 * Returns the timestamp of the most recent support report.
 */
export async function GET(request: NextRequest) {
  if (isCronAuthorized(request)) {
    return POST(request)
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json({ lastSync: null })
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseKey)
    const { data, error } = await supabase
      .from('pace_support_daily_reports')
      .select('generated_at')
      .order('generated_at', { ascending: false })
      .limit(1)
      .single()

    if (error || !data) return NextResponse.json({ lastSync: null })
    return NextResponse.json({ lastSync: data.generated_at })
  } catch {
    return NextResponse.json({ error: 'Failed to check sync status' }, { status: 500 })
  }
}
