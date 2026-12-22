import { hashToken, readSessionToken } from './auth.js'
import { findSessionUser } from './auth-store.js'
import type { ApiRequest } from './http.js'

/**
 * Who may see and use Indiplex at checkout. Same rules as ISGPay, without a
 * sandbox tester cookie: there is no Indiplex sandbox, so uat (mock) is never
 * offered on the Production deployment at all.
 *
 * production: Production deployment only, and then either the public launch
 * flag, or the private-test flag for a VERIFIED, allowlisted account.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

async function isLiveTester(req: ApiRequest): Promise<boolean> {
  if (process.env['INDIPLEX_LIVE_PRIVATE_TEST_ENABLED'] !== 'true') return false
  const allowed = new Set(
    (process.env['INDIPLEX_LIVE_TESTER_USER_IDS'] ?? '')
      .split(',')
      .map((id) => id.trim().toLowerCase())
      .filter((id) => UUID_RE.test(id)),
  )
  const token = readSessionToken(req)
  if (allowed.size === 0 || token === null) return false
  try {
    const user = await findSessionUser(hashToken(token))
    return user !== null && user.email_verified_at !== null && allowed.has(user.id.toLowerCase())
  } catch {
    return false
  }
}

export async function isIndiplexCheckoutOpen(req: ApiRequest): Promise<boolean> {
  if (process.env['INDIPLEX_CHECKOUT_ENABLED'] !== 'true') return false
  if (process.env['INDIPLEX_ENV']?.trim() !== 'production') return process.env['VERCEL_ENV'] !== 'production'
  if (process.env['VERCEL_ENV'] !== 'production') return false
  return process.env['INDIPLEX_PRODUCTION_LAUNCH_ENABLED'] === 'true' || isLiveTester(req)
}

/** The Re 1 test: live, and tester-only even after public launch. */
export async function isIndiplexPrivateTestOpen(req: ApiRequest): Promise<boolean> {
  if (process.env['INDIPLEX_ENV']?.trim() !== 'production') return false
  return (await isIndiplexCheckoutOpen(req)) && isLiveTester(req)
}
