/**
 * Server-side Indiplex configuration (Seller Aggregator API V02.1).
 *
 * Vercel never holds an Indiplex credential. It holds only the address of our
 * own relay, the token that relay accepts, and the seller identifier; the
 * relay adds Basic auth and x-api-key.
 *
 * No Indiplex sandbox is documented, so INDIPLEX_ENV=uat means MOCK ONLY: the
 * relay must be on localhost. A "test" setting can therefore never create a
 * real, payable intent.
 */
import { ConfigError } from './config.js'

export { ConfigError }

export type IndiplexEnv = 'uat' | 'production'

export const INDIPLEX_RELAY_HOST = 'indiplex-relay.authenticmedia.fun'

/** Held privately so JSON.stringify, console.log and spreads never reveal it. */
export class RelayToken {
  readonly #value: string

  constructor(value: string) {
    this.#value = value
  }

  get value(): string {
    return this.#value
  }

  toJSON(): string {
    return '[redacted]'
  }
}

export interface IndiplexConfig {
  readonly enabled: boolean
  readonly env: IndiplexEnv
  /** Origin only, e.g. https://indiplex-relay.authenticmedia.fun */
  readonly relayOrigin: string
  readonly relayToken: RelayToken
  readonly sellerId: string
  readonly expiryMinutes: number
}

function read(name: string): string {
  const raw = process.env[name]
  return typeof raw === 'string' ? raw.trim() : ''
}

function required(name: string, pattern: RegExp, rule: string): string {
  const value = read(name)
  if (!value) throw new ConfigError(`Missing required environment variable: ${name}`)
  if (!pattern.test(value)) throw new ConfigError(`${name} is malformed (expected ${rule})`)
  return value
}

function relayOrigin(env: IndiplexEnv): string {
  const value = read('INDIPLEX_RELAY_URL')
  if (!value) throw new ConfigError('Missing required environment variable: INDIPLEX_RELAY_URL')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ConfigError('INDIPLEX_RELAY_URL is not a valid URL')
  }
  const bare = url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password
  const allowed =
    env === 'production'
      ? url.protocol === 'https:' && url.hostname === INDIPLEX_RELAY_HOST && !url.port
      : url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (!bare || !allowed) throw new ConfigError('INDIPLEX_RELAY_URL is not allowed for this INDIPLEX_ENV')
  return url.origin
}

export function loadIndiplexConfig(): IndiplexConfig {
  const flag = read('INDIPLEX_ENABLED')
  if (flag !== '' && flag !== 'true' && flag !== 'false') {
    throw new ConfigError('INDIPLEX_ENABLED must be exactly "true" or "false"')
  }
  const env = read('INDIPLEX_ENV')
  if (env !== 'uat' && env !== 'production') throw new ConfigError('INDIPLEX_ENV must be "uat" or "production"')
  if (env === 'production' && process.env['VERCEL_ENV'] !== 'production') {
    throw new ConfigError('INDIPLEX_ENV=production is allowed only on the Vercel Production deployment')
  }

  const token = required('INDIPLEX_RELAY_TOKEN', /^[A-Za-z0-9_-]{32,128}$/, '32-128 URL-safe characters')
  const sellerId = required('INDIPLEX_SELLER_ID', /^[A-Za-z0-9_-]{4,40}$/, '4-40 characters')
  if (env === 'production' && [token, sellerId].some((v) => /mock/i.test(v))) {
    throw new ConfigError('INDIPLEX_ENV=production refuses mock values')
  }

  const expiry = read('INDIPLEX_EXPIRY_MINUTES') || '10'
  if (!/^\d{1,2}$/.test(expiry) || Number(expiry) < 1 || Number(expiry) > 60) {
    throw new ConfigError('INDIPLEX_EXPIRY_MINUTES must be 1-60')
  }

  return {
    enabled: flag === 'true',
    env,
    relayOrigin: relayOrigin(env),
    relayToken: new RelayToken(token),
    sellerId,
    expiryMinutes: Number(expiry),
  }
}
