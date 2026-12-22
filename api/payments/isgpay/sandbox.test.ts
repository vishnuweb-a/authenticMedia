import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApiResponse } from '../../_lib/http.js'
import handler from './sandbox.js'

const { rewrites } = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
  rewrites: Array<{ source: string; destination: string }>
}

async function get(tool?: string) {
  const out = { code: 0, body: '' }
  const res: ApiResponse = {
    status(c) { out.code = c; return res },
    setHeader() { return res },
    json() {},
    send(b) { out.body = b },
    end() {},
  }
  await handler({ method: 'GET', headers: {}, query: tool === undefined ? {} : { tool } }, res)
  return out
}

describe('ISGPay sandbox tools function', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each([
    ['uat', 'ISGPay UAT checkout'],
    ['tester', 'ISGPay sandbox tester access'],
  ])('the public %s URL is rewritten to its own page', async (tool, title) => {
    expect(rewrites).toContainEqual({
      source: `/api/payments/isgpay/${tool}`,
      destination: `/api/payments/isgpay/sandbox?tool=${tool}`,
    })
    vi.stubEnv('ISGPAY_UAT_ACCESS_KEY', 'k'.repeat(32))
    const page = await get(tool)
    expect(page.code).toBe(200)
    expect(page.body).toContain(title)
  })

  it('serves nothing without a known tool', async () => {
    vi.stubEnv('ISGPAY_UAT_ACCESS_KEY', 'k'.repeat(32))
    expect((await get()).code).toBe(404)
    expect((await get('other')).code).toBe(404)
  })
})
