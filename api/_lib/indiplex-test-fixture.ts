import { afterEach, beforeEach } from 'vitest'

/** Synthetic Indiplex values for tests only. Never a real credential or payer. */
export const INDIPLEX_FIXTURE: Readonly<Record<string, string>> = {
  INDIPLEX_ENABLED: 'true',
  INDIPLEX_ENV: 'uat',
  INDIPLEX_RELAY_URL: 'http://127.0.0.1:18080',
  INDIPLEX_RELAY_TOKEN: 'mock_relay_token_0123456789abcdef0123456789',
  INDIPLEX_SELLER_ID: 'MOCKSELLER01',
  INDIPLEX_EXPIRY_MINUTES: '10',
  INDIPLEX_CHECKOUT_ENABLED: 'true',
  INDIPLEX_PRODUCTION_LAUNCH_ENABLED: 'false',
  INDIPLEX_LIVE_PRIVATE_TEST_ENABLED: 'false',
  INDIPLEX_LIVE_TESTER_USER_IDS: '',
  INDIPLEX_DESKTOP_QR_ENABLED: 'false',
  INDIPLEX_RECONCILE_DISABLED: 'false',
  INDIPLEX_CRON_SECRET: 'mock_cron_secret_0123456789',
}

/** Production-shaped, still fake. */
export const PRODUCTION_FIXTURE: Readonly<Record<string, string>> = {
  INDIPLEX_ENV: 'production',
  INDIPLEX_RELAY_URL: 'https://indiplex-relay.authenticmedia.fun',
  INDIPLEX_RELAY_TOKEN: 'fake_live_token_0123456789abcdef0123456789',
  INDIPLEX_SELLER_ID: 'FAKESELLER99',
}

export function installIndiplexEnv(): void {
  const keys = [...new Set([...Object.keys(INDIPLEX_FIXTURE), ...Object.keys(PRODUCTION_FIXTURE), 'VERCEL_ENV'])]
  let saved: Record<string, string | undefined> = {}
  beforeEach(() => {
    saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
    delete process.env['VERCEL_ENV']
    Object.assign(process.env, INDIPLEX_FIXTURE)
  })
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

export function setProductionEnv(): void {
  Object.assign(process.env, PRODUCTION_FIXTURE)
  process.env['VERCEL_ENV'] = 'production'
}

/** The documented success envelope (p.10, p.15). */
export const envelope = (data: Record<string, unknown>): Record<string, unknown> => ({
  status: 'success',
  data: { status: 'SUCCESS', responseCode: '00', responseMessage: 'ok', ...data },
})

export const intentReply = (body: Record<string, unknown>, over: Record<string, unknown> = {}) =>
  envelope({
    orderId: body['orderId'],
    sellerIdentifier: body['sellerIdentifier'],
    amount: body['amount'],
    sellerInfo: { vpa: 'mock.seller@mockbank', mcc: '1520', payeeName: 'MOCK PAYEE PRIVATE LIMITED' },
    ...over,
  })

export const paidReply = (orderId: string, amount: string, over: Record<string, unknown> = {}) =>
  envelope({
    orderId,
    amount,
    sellerIdentifier: INDIPLEX_FIXTURE['INDIPLEX_SELLER_ID'],
    txnStatus: 'SUCCESS',
    npciTxnId: 'MOCKNPCI0001',
    rrn: '000000000001',
    ...over,
  })
