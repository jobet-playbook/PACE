import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

// Public endpoint (see proxy.ts) — reports status only, never error details.
export async function GET() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const timestamp = new Date().toISOString()

  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json({ status: 'unhealthy', timestamp, database: 'not configured' }, { status: 503 })
  }

  const supabase = createClient(supabaseUrl, supabaseKey)
  const { error } = await supabase.from('pace_qa_daily_reports').select('id').limit(1)

  if (error) {
    return NextResponse.json({ status: 'unhealthy', timestamp, database: 'disconnected' }, { status: 503 })
  }
  return NextResponse.json({ status: 'healthy', timestamp, database: 'connected' })
}
