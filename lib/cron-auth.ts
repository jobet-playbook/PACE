import { timingSafeEqual } from 'crypto'

/**
 * True when the request carries `Authorization: Bearer <CRON_SECRET>`.
 * Fails closed: if CRON_SECRET is not configured, nothing is authorized.
 */
export function isCronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false

  const header = request.headers.get('authorization') ?? ''
  const expected = Buffer.from(`Bearer ${secret}`)
  const actual = Buffer.from(header)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
