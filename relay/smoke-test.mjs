// Runs the real Caddyfile against a fake upstream on localhost with mock values.
//   node relay/smoke-test.mjs <path-to-caddy-binary>
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, request } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createCallbackServer } from './callback.mjs'

const caddy = process.argv[2] ?? 'caddy'
const config = join(dirname(fileURLToPath(import.meta.url)), 'Caddyfile')
const env = {
  ...process.env,
  INDIPLEX_RELAY_HOST: 'http://127.0.0.1:18080',
  INDIPLEX_UPSTREAM: 'http://127.0.0.1:18081',
  INDIPLEX_BASIC_AUTH: 'bW9ja191c2VyOm1vY2tfcGFzcw==',
  INDIPLEX_ACCESS_TOKEN: 'mock_access_token_value',
  INDIPLEX_RELAY_TOKEN: 'mock_relay_token_0123456789abcdef0123456789',
  INDIPLEX_CLIENT1_TOKEN: 'mock_client_token_0123456789abcdef012345678',
}

const valid = spawnSync(caddy, ['validate', '--config', config, '--adapter', 'caddyfile'], { env, encoding: 'utf8' })
assert.equal(valid.status, 0, valid.stderr || String(valid.error))
console.log('PASS caddy validate')

const seen = []
const upstream = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    seen.push({ url: req.url, headers: req.headers, body })
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"success"}')
  })
})
await new Promise((resolve) => upstream.listen(18081, '127.0.0.1', resolve))

const callback = createCallbackServer({ accessToken: env.INDIPLEX_ACCESS_TOKEN, cronSecret: 'mock', appUrl: 'http://127.0.0.1:18081' })
const sources = []
callback.prependListener('request', (req) => sources.push(req.headers['x-forwarded-for']))
await new Promise((resolve) => callback.listen(8787, '127.0.0.1', resolve))

const relay = spawn(caddy, ['run', '--config', config, '--adapter', 'caddyfile'], { env })
let logs = ''
relay.stdout.on('data', (chunk) => (logs += chunk))
relay.stderr.on('data', (chunk) => (logs += chunk))

// node:http sends the path untouched (fetch would normalise traversal away).
function call(path, { method = 'POST', token = env.INDIPLEX_RELAY_TOKEN, headers = {}, body = '{}' } = {}) {
  return new Promise((resolve, reject) => {
    const auth = token === null ? {} : { Authorization: `Bearer ${token}` }
    const req = request({ host: '127.0.0.1', port: 18080, path, method, headers: { ...auth, ...headers } }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
    req.end(method === 'GET' ? undefined : body)
  })
}

try {
  for (let i = 0; i < 50; i += 1) {
    try {
      await call('/ready')
      break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  const allowed = [
    '/api/v1/seller/regupiintent',
    '/api/v1/seller/upiintentstatus',
    '/api/v1/seller/fetchtransaction/byorderid',
    '/verification/ip',
  ]
  for (const path of allowed) assert.equal(await call(path), 200, path)
  console.log('PASS four allowed paths are forwarded')

  seen.length = 0
  await call(allowed[0], {
    headers: { 'x-api-key': 'caller_supplied', Cookie: 'a=b', 'Content-Type': 'text/plain' },
    body: '{"orderId":"X"}',
  })
  const [got] = seen
  assert.equal(got.headers.authorization, `Basic ${env.INDIPLEX_BASIC_AUTH}`)
  assert.equal(got.headers['x-api-key'], env.INDIPLEX_ACCESS_TOKEN)
  assert.equal(got.headers['content-type'], 'application/json')
  assert.equal(got.headers.cookie, undefined)
  assert.equal(got.headers['x-forwarded-for'], undefined)
  assert.equal(got.headers.host, '127.0.0.1:18081')
  assert.equal(got.body, '{"orderId":"X"}')
  console.log('PASS headers replaced, body untouched')

  seen.length = 0
  const refused = [
    [allowed[0], { token: null }],
    [allowed[0], { token: 'wrong' }],
    [allowed[0], { method: 'GET' }],
    ['/api/v1/seller/fetchtransactions', {}],
    ['/api/v1/seller/other', {}],
    ['/api/v1/other/../seller/regupiintent', {}],
    ['/api/v1/seller/%72egupiintent', {}],
    ['/API/V1/SELLER/REGUPIINTENT', {}],
    [`${allowed[0]}?x=1`, {}],
    [`${allowed[0]}/`, {}],
    ['/', {}],
    // Loopback is not an allowlisted source, so even the right token is refused.
    [`/clients/c1${allowed[0]}`, { token: env.INDIPLEX_CLIENT1_TOKEN }],
    [`/clients/c1${allowed[0]}`, {}],
    [allowed[0], { token: env.INDIPLEX_CLIENT1_TOKEN }],
  ]
  for (const [path, options] of refused) assert.equal(await call(path, options), 404, `${path} ${JSON.stringify(options)}`)
  assert.equal(seen.length, 0, 'a refused request reached the upstream')
  console.log('PASS everything else is 404 and never reaches the upstream')

  // Indiplex sends no relay token. 401 and 422 come from the callback service itself.
  assert.equal(await call('/callback/indiplex', { token: null, body: '{"token":"a.b.c"}' }), 401)
  assert.equal(await call('/callback/indiplex', { token: null }), 422)
  for (const [path, options] of [['/callback/indiplex?x=1', {}], ['/callback/indiplex/', {}], ['/callback/indiplex', { method: 'GET' }]]) {
    assert.equal(await call(path, options), 404, path)
  }
  assert.equal(seen.length, 0, 'a callback request reached Indiplex')
  console.log('PASS callback route reaches only the callback service')

  // The callback service trusts this header for unsigned notifications.
  await call('/callback/indiplex', { token: null, headers: { 'X-Forwarded-For': '13.202.47.244' } })
  assert.equal(sources.at(-1), '127.0.0.1')
  console.log('PASS a caller cannot choose its source address')

  assert.notEqual(await call(allowed[0], { body: 'x'.repeat(20 * 1024) }), 200)
  console.log('PASS oversized body is refused')

  for (const secret of [env.INDIPLEX_RELAY_TOKEN, env.INDIPLEX_ACCESS_TOKEN, env.INDIPLEX_BASIC_AUTH]) {
    assert.ok(!logs.includes(secret), 'a secret reached the logs')
  }
  assert.ok(logs.includes('/api/v1/seller/regupiintent'), 'access log is missing')
  console.log('PASS access log written without secrets')
  console.log('\nALL RELAY CHECKS PASSED')
} finally {
  relay.kill()
  upstream.close()
  callback.close()
}
