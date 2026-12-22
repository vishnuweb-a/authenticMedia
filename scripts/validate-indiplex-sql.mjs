// Runs the Indiplex migration (on top of the ISGPay ones) on in-memory Postgres.
// No network, no real database. PGlite has one backend: lock CONTENTION is not
// exercised here.
//
//   npm i --no-save @electric-sql/pglite@0.2.17 && node scripts/validate-indiplex-sql.mjs
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const { PGlite } = await import('@electric-sql/pglite')
const db = new PGlite()
const sql = (path) => readFileSync(`${process.cwd()}/supabase/${path}`, 'utf8')

// The same base-schema stub the ISGPay validator builds.
const base = readFileSync(`${process.cwd()}/scripts/validate-isgpay-sql.mjs`, 'utf8').split('await db.exec(`')[1].split('`)')[0]
await db.exec(base)
for (const f of ['20261117_isgpay_uat_orders.sql', '20261119_isgpay_gateway_environment.sql', '20261120_revoke_browser_settle_payment.sql']) {
  await db.exec(sql(`migrations/${f}`))
}

const check = (name, cond) => { assert.ok(cond, name); console.log('PASS', name) }
const rows = async (q, p) => (await db.query(q, p)).rows
const one = async (q, p) => (await rows(q, p))[0]
const checks = async (file) => (await db.query(sql(`manual/${file}`))).rows.filter((r) => r.ok !== true)

check('preflight is all ok', (await checks('20261222_preflight.sql')).length === 0)
await db.exec(sql('migrations/20261222_indiplex_gateway.sql'))
await db.exec(sql('migrations/20261222_indiplex_gateway.sql'))
check('migration applies and re-applies', true)
check('postcheck is all ok', (await checks('20261222_postcheck.sql')).length === 0)

let n = 0
const ref = (p = 'IPX') => p + 'MWLZZW6Y' + (++n).toString(16).toUpperCase().padStart(16, '0')
const G = (i) => `0000000${i}-0000-4000-8000-000000000000`
const U = (await one(`insert into app_private.app_users default values returning id`)).id

async function create(guest, env, user = null) {
  const r = ref()
  try {
    const row = await one(`select * from public.create_indiplex_order(array['audit'], $1, $2::uuid, $3, null, null, null, $4::uuid)`, [r, guest, env, user])
    return { ok: true, ref: r, total: row.total_inr }
  } catch (e) { return { ok: false, code: e.code, detail: e.detail } }
}
const settle = async (r, status, txn, env) =>
  (await one(`select public.settle_indiplex_order($1,$2,$3,$4) s`, [r, status, txn, env])).s
const state = async (r) =>
  one(`select o.status, o.gateway_order_id, p.status pay, p.provider_payment_id txn from orders o join payments p on p.order_id = o.id where o.reference = $1`, [r])
const throws = async (fn) => { try { await fn(); return false } catch { return true } }

const a = await create(G(1), 'production', U)
check('live order priced from the catalogue', a.ok && a.total === 149)
check('a second pending live order is refused (IG409)', (await create(G(1), 'production')).code === 'IG409')
check('same account, other device, is refused', (await create(G(2), 'production', U)).code === 'IG409')

await db.query(`select * from public.create_isgpay_order(array['audit'], $1, $2::uuid, 'production', null, null, null, null)`, [ref('ISG'), G(3)])
check('a pending live ISGPay order blocks Indiplex', (await create(G(3), 'production')).code === 'IG409')
check('a mock (uat) order is never blocked', (await create(G(3), 'uat')).ok)

const attach = async (r, id) => (await one(`select public.attach_indiplex_order($1,$2) s`, [r, id])).s
check('gateway id attaches', await attach(a.ref, 'REQ-1'))
check('re-attaching the same id is fine', await attach(a.ref, 'REQ-1'))
check('a different id is refused', !(await attach(a.ref, 'REQ-2')))

check('the wrong environment cannot settle', (await settle(a.ref, 'succeeded', 'TXN1', 'uat')) === null)
check('paid without a transaction id is refused', await throws(() => settle(a.ref, 'succeeded', null, 'production')))
check('ISGPay settlement cannot touch an Indiplex order', (await one(`select public.settle_isgpay_order($1,'succeeded','x','production') s`, [a.ref])).s === null)
check('settles once', (await settle(a.ref, 'succeeded', 'TXN1', 'production')) !== null)
let s = await state(a.ref)
check('order paid, payment succeeded with the transaction id', s.status === 'paid' && s.pay === 'succeeded' && s.txn === 'TXN1')
check('second settle is a no-op', (await settle(a.ref, 'requires_review', 'TXN9', 'production')) === null && (await state(a.ref)).status === 'paid')
check('attach refused after settlement', !(await attach(a.ref, 'REQ-1')))

const b = await create(G(4), 'production')
await settle(b.ref, 'succeeded', 'TXN1', 'production')
s = await state(b.ref)
check('a reused bank transaction goes to requires_review, never paid', s.status === 'requires_review' && s.pay === 'requires_review' && s.txn === null)

const c = await create(G(5), 'production')
await settle(c.ref, 'failed', null, 'production')
check('an undelivered intent is marked failed', (await state(c.ref)).status === 'failed')
check('a failed order can never become paid', (await settle(c.ref, 'succeeded', 'TXN3', 'production')) === null)
check('and no longer blocks the shopper', (await create(G(5), 'production')).ok)
check('a foreign reference format is refused', await throws(() => db.query(`select * from public.create_indiplex_order(array['audit'], 'ISG1', $1::uuid, 'uat')`, [G(6)])))

const testSql = sql('migrations/20261222b_indiplex_private_test_order.sql')
await db.exec(testSql)
await db.exec(testSql)
const t = ref()
const testOrder = await one(`select * from public.create_indiplex_test_order($1, $2::uuid)`, [t, U])
check('the private test order is exactly Re 1', testOrder.total_inr === 1)
check('it adds nothing to the catalogue', (await rows(`select 1 from services where price_inr = 1`)).length === 0)
check('a second pending test order for the account is refused', await throws(() => db.query(`select * from public.create_indiplex_test_order($1, $2::uuid)`, [ref(), U])))
check('a test order needs an account', await throws(() => db.query(`select * from public.create_indiplex_test_order($1, null)`, [ref()])))
check('it settles like any order', (await settle(t, 'succeeded', 'TXN-TEST', 'production')) !== null && (await state(t)).status === 'paid')

for (const role of ['anon', 'authenticated']) {
  const p = await one(`select has_function_privilege($1, 'public.create_indiplex_test_order(text, uuid)', 'execute') p`, [role])
  check(`${role} cannot execute create_indiplex_test_order`, !p.p)
}

for (const role of ['anon', 'authenticated']) {
  const r = await one(`select has_function_privilege($1, 'public.settle_indiplex_order(text, text, text, text)', 'execute') p`, [role])
  check(`${role} cannot execute settle_indiplex_order`, !r.p)
}

check('rollback refuses once Indiplex orders exist', await throws(() => db.exec(sql('manual/20261222_rollback.sql'))))
await db.exec('rollback')
await db.exec(`delete from orders where payment_method = 'indiplex'`)
await db.exec(sql('manual/20261222_rollback.sql'))
check('rollback succeeds on an empty set', (await rows(`select 1 from pg_proc where proname like '%indiplex%'`)).length === 0)
console.log('\nALL INDIPLEX SQL CHECKS PASSED')
