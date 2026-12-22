import { describe, expect, it, vi } from 'vitest'

import { loadIndiplexConfig } from './indiplex-config.js'
import type { IndiplexOrder } from './indiplex-db.js'
import { settleIndiplexOrder, type IndiplexSettleDeps } from './indiplex-settle.js'
import { envelope, installIndiplexEnv, intentReply, paidReply, setProductionEnv } from './indiplex-test-fixture.js'
import { buildUpiLink, generateIndiplexRef, INDIPLEX_REF_RE, queryIntentStatus, registerIntent, toPaise } from './indiplex.js'

/** Offline only: every gateway reply is synthetic and no database is touched. */

installIndiplexEnv()

const reply = (body: unknown, status = 200) =>
  vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify(body), { status }))

const REF = 'IPX00000000000000000000001A'.slice(0, 27)

describe('config', () => {
  it('loads the mock setup and never serialises the relay token', () => {
    const config = loadIndiplexConfig()
    expect(config).toMatchObject({ enabled: true, env: 'uat', expiryMinutes: 10 })
    expect(JSON.stringify(config)).not.toContain('mock_relay_token')
  })

  it('uat cannot reach a real relay, so a test can never take money', () => {
    process.env['INDIPLEX_RELAY_URL'] = 'https://indiplex-relay.authenticmedia.fun'
    expect(() => loadIndiplexConfig()).toThrow(/INDIPLEX_RELAY_URL/)
  })

  it('production needs the Production deployment, the pinned host and no mock values', () => {
    setProductionEnv()
    expect(loadIndiplexConfig().relayOrigin).toBe('https://indiplex-relay.authenticmedia.fun')
    for (const bad of ['http://indiplex-relay.authenticmedia.fun', 'https://evil.example', 'http://127.0.0.1:18080', 'https://indiplex-relay.authenticmedia.fun/x']) {
      process.env['INDIPLEX_RELAY_URL'] = bad
      expect(() => loadIndiplexConfig()).toThrow(/INDIPLEX_RELAY_URL/)
    }
    setProductionEnv()
    process.env['INDIPLEX_SELLER_ID'] = 'MOCKSELLER01'
    expect(() => loadIndiplexConfig()).toThrow(/mock/)
    setProductionEnv()
    process.env['VERCEL_ENV'] = 'preview'
    expect(() => loadIndiplexConfig()).toThrow(/Production deployment/)
  })

  it('names the variable, never the value', () => {
    process.env['INDIPLEX_RELAY_TOKEN'] = 'short'
    expect(() => loadIndiplexConfig()).toThrow('INDIPLEX_RELAY_TOKEN is malformed')
  })
})

describe('client', () => {
  it('reference format and amounts', () => {
    expect(generateIndiplexRef()).toMatch(INDIPLEX_REF_RE)
    expect([toPaise('10'), toPaise('10.5'), toPaise('499.00')]).toEqual([1000, 1050, 49900])
    for (const bad of [10, '10.001', '-1', '0', '1e3', '', ' 10', undefined]) expect(toPaise(bad)).toBeNull()
  })

  it('registers with the documented path and body, authenticating only to the relay', async () => {
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) =>
      new Response(JSON.stringify(intentReply(JSON.parse(String(init?.body)), { orderId: 'REQ-1' }))),
    )
    const result = await registerIntent(loadIndiplexConfig(), REF, 49900, fetchImpl as typeof fetch)
    expect(result).toEqual({
      kind: 'registered',
      intent: { gatewayOrderId: 'REQ-1', vpa: 'mock.seller@mockbank', mcc: '1520', payeeName: 'MOCK PAYEE PRIVATE LIMITED' },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:18080/api/v1/seller/regupiintent')
    expect(init?.headers).toEqual({ Authorization: `Bearer ${process.env['INDIPLEX_RELAY_TOKEN']}`, 'Content-Type': 'application/json' })
    expect(JSON.parse(String(init?.body))).toEqual({
      orderId: REF,
      sellerIdentifier: 'MOCKSELLER01',
      amount: '499.00',
      expiryInMinutes: '10',
      mode: 'UPI',
    })
  })

  it.each([
    ['another amount', { amount: '1.00' }],
    ['another seller', { sellerIdentifier: 'SOMEONE' }],
    ['no sellerInfo', { sellerInfo: undefined }],
    ['a VPA that would break the link', { sellerInfo: { vpa: 'a@b&am=1', mcc: '1520', payeeName: 'X Y' } }],
    ['an error code', { responseCode: '01' }],
    ['status ERROR', { status: 'ERROR' }],
  ])('rejects a registration reply with %s', async (_name, over) => {
    const body = intentReply({ orderId: REF, sellerIdentifier: 'MOCKSELLER01', amount: '499.00' }, over)
    const result = await registerIntent(loadIndiplexConfig(), REF, 49900, reply(body) as typeof fetch)
    expect(result.kind).toBe('rejected')
  })

  it.each([
    ['HTTP 500', reply({}, 500), 'http_500'],
    ['HTTP 429', reply({}, 429), 'http_429'],
    ['garbage', vi.fn(async () => new Response('<html>')), 'transport'],
    ['a timeout', vi.fn(async () => Promise.reject(new Error('timeout'))), 'transport'],
    ['outer failure', reply({ status: 'error' }), 'unreadable'],
  ])('a status query with %s is inconclusive', async (_name, fetchImpl, reason) => {
    expect(await queryIntentStatus(loadIndiplexConfig(), REF, fetchImpl as typeof fetch)).toEqual({ kind: 'inconclusive', reason })
  })

  it('builds the p.6 link with our reference and an encoded payee', () => {
    const link = buildUpiLink({ gatewayOrderId: 'REQ-1', vpa: 'mock.seller@mockbank', mcc: '1520', payeeName: 'A & B Ltd' }, REF, 49900)
    expect(link).toBe(`upi://pay?pa=mock.seller@mockbank&pn=A%20%26%20B%20Ltd&mc=1520&tr=${REF}&am=499.00&cu=INR`)
  })
})

describe('settlement', () => {
  const order = (over: Partial<IndiplexOrder> = {}): IndiplexOrder => ({
    reference: REF,
    status: 'pending_payment',
    totalInr: 499,
    accessToken: 't',
    createdAt: '2026-12-22T00:00:00Z',
    environment: 'uat',
    gatewayOrderId: 'REQ-1',
    ...over,
  })

  function run(data: unknown, over: Partial<IndiplexOrder> = {}, extra: IndiplexSettleDeps = {}) {
    let stored = order(over)
    const settleRow = vi.fn(async (_r: string, target: string) => {
      stored = { ...stored, status: target === 'succeeded' ? 'paid' : target }
      return 'id'
    })
    const fetchImpl = reply(data)
    const deps: IndiplexSettleDeps = {
      findOrder: async () => stored,
      query: (config, id) => queryIntentStatus(config, id, fetchImpl as typeof fetch),
      settleRow,
      ...extra,
    }
    return { result: settleIndiplexOrder(loadIndiplexConfig(), REF, deps), settleRow, fetchImpl }
  }

  it('a matching SUCCESS is paid, queried with the id Indiplex returned', async () => {
    const { result, settleRow, fetchImpl } = run(paidReply('REQ-1', '499.00'))
    expect(await result).toMatchObject({ outcome: 'paid', status: 'paid' })
    expect(settleRow).toHaveBeenCalledExactlyOnceWith(REF, 'succeeded', 'MOCKNPCI0001', 'uat')
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({ orderId: 'REQ-1' })
  })

  it.each([
    ['only the query succeeded', envelope({ orderId: 'REQ-1' })],
    ['txnStatus PENDING', paidReply('REQ-1', '499.00', { txnStatus: 'PENDING' })],
    ['txnStatus FAILED', paidReply('REQ-1', '499.00', { txnStatus: 'FAILED' })],
    ['a numeric amount', paidReply('REQ-1', '499.00', { amount: 499 })],
    ['no bank transaction id', paidReply('REQ-1', '499.00', { npciTxnId: '', rrn: '' })],
    ['an error envelope', { status: 'error' }],
  ])('stays pending, never failed, when %s', async (_name, data) => {
    const { result, settleRow } = run(data)
    expect((await result).outcome).toBe('pending')
    expect(settleRow).not.toHaveBeenCalled()
  })

  it.each([
    ['amount', paidReply('REQ-1', '498.99')],
    ['seller', paidReply('REQ-1', '499.00', { sellerIdentifier: 'OTHER' })],
    ['order id', paidReply('REQ-2', '499.00')],
  ])('a SUCCESS with another %s needs review', async (_name, data) => {
    const { result, settleRow } = run(data)
    expect((await result).outcome).toBe('requires_review')
    expect(settleRow).toHaveBeenCalledWith(REF, 'requires_review', 'MOCKNPCI0001', 'uat')
  })

  it('reports requires_review when the database downgrades a reused transaction', async () => {
    let status = 'pending_payment'
    const { result } = run(paidReply('REQ-1', '499.00'), {}, {
      findOrder: async () => order({ status }),
      settleRow: async () => ((status = 'requires_review'), 'id'),
    })
    expect((await result).outcome).toBe('requires_review')
  })

  it('never queries a settled order or another environment', async () => {
    for (const over of [{ status: 'paid' }, { status: 'failed' }, { environment: 'production' as const }, { environment: null }]) {
      const { result, fetchImpl, settleRow } = run(paidReply('REQ-1', '499.00'), over)
      await result
      expect(fetchImpl).not.toHaveBeenCalled()
      expect(settleRow).not.toHaveBeenCalled()
    }
  })

  it('a lost race writes nothing twice', async () => {
    const { result } = run(paidReply('REQ-1', '499.00'), {}, { settleRow: async () => null })
    expect((await result).outcome).toBe('already_settled')
  })

  it('works with every checkout flag off', async () => {
    process.env['INDIPLEX_ENABLED'] = 'false'
    process.env['INDIPLEX_CHECKOUT_ENABLED'] = 'false'
    expect((await run(paidReply('REQ-1', '499.00')).result).outcome).toBe('paid')
  })
})
