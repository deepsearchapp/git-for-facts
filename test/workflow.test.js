import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  symlinkSync,
  readdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'facts-test-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const file = (name) => join(cwd, name)
  const write = (name, data) => writeFileSync(file(name), data)
  const lock = () => readFileSync(file('facts.lock'), 'utf8')
  function run(code, ...args) {
    const r = spawnSync(process.execPath, [cli, ...args, '--json', '--offline'], {
      cwd,
      encoding: 'utf8',
    })
    assert.equal(r.status, code, r.stdout + r.stderr)
    return JSON.parse(r.stdout || r.stderr)
  }
  function plan(value) {
    write('plan.json', JSON.stringify({ value }))
  }
  const add = (...args) =>
    run(0, 'track', 'How much?', '--source', 'plan.json', '--pointer', '/value', ...args)
  return { run, write, lock, file, cwd, plan, add }
}

test('date conditions distinguish bad option quoting from a bad source', (t) => {
  const { run, write, lock, file } = workspace(t)
  const track = ['track', 'Rate?', '--id', 'rate', '--source', 'rate.json', '--pointer', '/rate']
  const quoted = '/date="2025-01-06"'
  write('rate.json', '{"date":"2025-01-06","rate":1.2}')
  const bad = run(2, ...track, '--expect', '/date=2025-01-06')
  assert.match(bad.error, /--expect value for \/date/)
  assert.ok(bad.error.includes(quoted))
  assert.equal(existsSync(file('facts.lock')), false)
  run(0, ...track)
  const before = lock()
  for (const value of ['2025-01-06', '1.2.3', '01']) {
    assert.match(run(2, 'guard', 'rate', '--expect', '/date=' + value).error, /--expect.*\/date/)
    assert.equal(lock(), before)
  }
  run(0, 'guard', 'rate', '--expect', quoted)
  run(0, 'check')
  write('rate.json', '{"date":"2025-01-07","rate":1.2}')
  assert.match(run(2, 'check').results[0].error, /Context changed at \/date/)
  write('rate.json', '{')
  assert.equal(run(2, 'check').results[0].error, 'Invalid JSON source')
})

test('a question becomes a plan, accepts only the reviewed value and records a reversal', (t) => {
  const { run, lock, add, plan, cwd } = workspace(t)
  const q = run(0, 'track', 'How much?', '--id', 'price')
  assert.equal(q.rule, null)
  assert.equal(run(2, 'check').results[0].status, 'pending')
  plan(20)
  assert.equal(add().id, 'price')
  const first = lock()
  assert.equal(run(0, 'check').code, 0)
  plan(25)
  const { review, results } = run(1, 'diff')
  assert.equal(results[0].previous.value, 20)
  assert.equal(results[0].value, 25)
  assert.equal(run(1, 'check').review, review)
  assert.equal(first, lock())
  run(2, 'update')
  run(2, 'update', 'price', '--accept', review)
  plan(30)
  run(2, 'update', '--accept', review)
  assert.equal(first, lock())
  plan(25)
  run(0, 'update', '--accept', review)
  assert.equal(run(0, 'check').results[0].status, 'unchanged')
  plan(20)
  run(0, 'update', 'price', '--accept', run(1, 'diff', 'price').review)
  assert.deepEqual(
    run(0, 'history', 'price').facts[0].history.map((x) => x.value),
    [20, 25, 20],
  )
  plan(25)
  run(2, 'update', '--accept', review)
  assert.deepEqual(readdirSync(cwd).sort(), ['facts.lock', 'plan.json'])
})

test('one unavailable fact blocks the batch but an explicit single review can proceed', (t) => {
  const { run, write, lock, plan, add } = workspace(t)
  plan(1)
  add('--id', 'price')
  write('docs.md', 'Other\nFree limit: 3 GB\n')
  run(
    0,
    'track',
    'Quota?',
    '--id',
    'limit',
    '--source',
    'docs.md',
    '--line',
    'Free limit: {value} GB',
  )
  const saved = lock()
  plan(2)
  write('docs.md', 'Free limit: 4 GB\nFree limit: 5 GB\n')
  const blocked = run(2, 'check')
  assert.equal(blocked.review, null)
  assert.match(blocked.results[1].error, /Multiple/)
  assert.equal(lock(), saved)
  run(0, 'update', 'price', '--accept', run(1, 'diff', 'price').review)
  assert.equal(run(0, 'list', 'limit').facts[0].history[0].value, '3')
  write('docs.md', 'Quota unavailable\n')
  assert.match(run(2, 'diff', 'limit').results[0].error, /No matching/)
})

test('bad input, duplicate IDs and failed reads cannot replace accepted answers', (t) => {
  const { run, write, file, lock, plan, add } = workspace(t)
  run(2, 'check')
  run(2, 'track', 'Invalid', '--source', 'bad.json', '--pointer', 'no')
  run(2, 'track', 'Invalid', '--source', 'bad.json', '--line', '{value}')
  run(2, 'track', 'Remote', '--source', 'https://example.com/data', '--pointer', '/n')
  assert.ok(!existsSync(file('facts.lock')))
  plan(false)
  add('--id', 'enabled')
  const first = lock()
  run(2, 'track', 'How much?')
  run(2, 'track', 'Another?', '--id', 'enabled')
  run(2, 'check', 'unknown')
  run(2, 'history', '--id', 'invalid')
  run(2, 'track', 'Another?', '--id', 'a', '--id', 'b')
  write('plan.json', 'broken')
  assert.match(run(2, 'check').results[0].error, /Invalid JSON/)
  assert.equal(first, lock())
  write('facts.lock', '{"version":100,"facts":[]}')
  run(2, 'track', 'New?')
  assert.equal(lock(), '{"version":100,"facts":[]}')
})

test('refuses local symlinks, private paths, active writers and damaged history', (t) => {
  const { run, file, write, lock, plan, add } = workspace(t)
  plan(2)
  symlinkSync(file('plan.json'), file('link.json'))
  for (const source of ['link.json', '../plan.json', '.env', '/etc/hosts', 'file:///etc/hosts']) {
    run(2, 'track', 'Question', '--source', source, '--pointer', '/value')
  }
  write('.facts-write', '')
  run(2, 'track', 'Pending')
  assert.ok(!existsSync(file('facts.lock')))
  rmSync(file('.facts-write'))
  add()
  const state = JSON.parse(lock())
  state.facts[0].history[0].value = null
  write('facts.lock', JSON.stringify(state))
  run(2, 'check')
  assert.deepEqual(JSON.parse(lock()), state)
})

test('an older writer cannot clobber a newer revision', (t) => {
  const { cwd, plan, add, lock } = workspace(t)
  plan(1)
  add()
  const module = new URL('../src/store.js', import.meta.url).href
  const script =
    'import {load,save} from ' +
    JSON.stringify(module) +
    ';' +
    'const a=await load(), b=await load();a.lock.facts[0].question="First";' +
    'await save(a);b.lock.facts[0].question="Second";await save(b)'
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd,
    encoding: 'utf8',
  })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /changed during/)
  assert.equal(JSON.parse(lock()).facts[0].question, 'First')
})

test('multi-fact review is all or nothing even after a source disappears', (t) => {
  const { file, plan, add, write, run, lock } = workspace(t)
  plan(4)
  add()
  write('price.txt', 'Price 50')
  run(0, 'track', 'Price?', '--source', 'price.txt', '--line', 'Price {value}')
  const first = lock()
  plan(5)
  write('price.txt', 'Price 51')
  const { review } = run(1, 'diff')
  rmSync(file('price.txt'))
  run(2, 'update', '--accept', review)
  assert.equal(lock(), first)
  write('price.txt', 'Price 51')
  run(0, 'update', '--accept', review)
  assert.deepEqual(
    JSON.parse(lock()).facts.map((f) => f.history.at(-1).value),
    [5, '51'],
  )
})

test('price context changes block stale approvals without invalidating a separate seat review', (t) => {
  const { run, write, lock } = workspace(t)
  const offer = (amount, currency, seats, extra = {}) =>
    write(
      'plan.json',
      JSON.stringify({
        pro: { amount, currency, period: 'month', basis: 'seat', seats, ...extra },
      }),
    )
  offer(20, 'USD', 5)
  const track = (id, key) =>
    run(0, 'track', id + '?', '--id', id, '--source', 'plan.json', '--pointer', '/pro/' + key)
  assert.deepEqual(track('price', 'amount').rule.expect, {
    '/pro/currency': 'USD',
    '/pro/period': 'month',
    '/pro/basis': 'seat',
  })
  assert.equal(track('seats', 'seats').rule.expect, undefined)
  const start = lock()
  offer(20, 'EUR', 5)
  const mismatch = run(2, 'check', 'price')
  assert.equal(mismatch.review, null)
  assert.equal(mismatch.results[0].status, 'unavailable')
  assert.match(mismatch.results[0].error, /currency.*USD.*EUR/)
  offer(25, 'USD', 8)
  const batch = run(1, 'diff').review
  const price = run(1, 'diff', 'price').review
  const seats = run(1, 'diff', 'seats').review
  for (const extra of [
    { period: 'year' },
    { basis: 'team' },
    { currency: 'EUR' },
    { currency: undefined },
    { currency: null },
    { unit: 'cents' },
  ]) {
    offer(25, 'USD', 8, extra)
    assert.equal(run(2, 'diff').review, null)
    run(2, 'update', '--accept', batch)
    run(2, 'update', 'price', '--accept', price)
    assert.equal(lock(), start)
  }
  offer(25, 'EUR', 8)
  run(0, 'update', 'seats', '--accept', seats)
  offer(25, 'USD', 8, { unrelated: 'news' })
  run(0, 'update', 'price', '--accept', price)
  assert.equal(run(0, 'check').review, null)
})

test('legacy price rules require explicit confirmation, preserving history and expiring old IDs', (t) => {
  const { run, write, lock } = workspace(t)
  write('plan.json', '{"price":20}')
  run(0, 'track', 'Listed price?', '--id', 'usd', '--source', 'plan.json', '--pointer', '/price')
  const before = lock()
  write('plan.json', '{"price":25}')
  const review = run(1, 'diff').review
  write('plan.json', '{"price":25,"currency":"USD","period":"month"}')
  assert.match(run(2, 'check').results[0].error, /currency/)
  run(2, 'guard', 'usd', '--expect', '/currency=USD')
  run(2, 'guard', 'usd', '--expect', '/currency=EUR', '--expect', '/period=month')
  assert.equal(lock(), before)
  const guarded = run(0, 'guard', 'usd', '--expect', '/currency=USD', '--expect', '/period=month')
  assert.deepEqual(guarded.history, JSON.parse(before).facts[0].history)
  run(2, 'update', '--accept', review)
  assert.notEqual(run(1, 'diff').review, review)
  write('plan.json', '{"price":25,"currency":"EUR","period":"month"}')
  run(2, 'guard', 'usd', '--expect', '/currency=EUR')
  run(2, 'check')
})

test('explicit conditions check exact scalar types, escaped paths and row identity', (t) => {
  const { add, write, lock, run } = workspace(t)
  const data = { value: 20, 'a/b': [{ sku: 'pro' }], active: true, count: 1, label: '1' }
  const set = (updates) => write('plan.json', JSON.stringify({ ...data, ...updates }))
  set()
  run(0, 'track', 'How much?')
  const saved = lock()
  for (const bad of [
    'oops',
    '/missing=GBP',
    '/value=20',
    '/active="true"',
    '/count=1.0000000000000001',
    '/bad~2=foo',
    '/count=null',
    '/count=[]',
    '/label=1',
    '/a~1b/0/sku=basic',
  ]) {
    run(2, 'track', 'How much?', '--source', 'plan.json', '--pointer', '/value', '--expect', bad)
    assert.equal(lock(), saved)
  }
  run(2, 'track', 'How much?', '--expect', '/count=1')
  run(
    2,
    'track',
    'How much?',
    '--source',
    'plan.json',
    '--pointer',
    '/value',
    '--expect',
    '/count=1',
    '--expect',
    '/count=1',
  )
  add(
    '--expect',
    '/a~1b/0/sku=pro',
    '--expect',
    '/active=true',
    '--expect',
    '/count=1',
    '--expect',
    '/label="1"',
  )
  run(0, 'check')
  for (const update of [{ active: 'true' }, { count: '1' }, { 'a/b': [{ sku: 'free' }] }]) {
    set(update)
    run(2, 'check')
  }
  const state = JSON.parse(lock())
  for (const bad of [null, [], {}, { '/path': {} }, { '/value': 20 }, { bad: 2 }]) {
    state.facts[0].rule.expect = bad
    write('facts.lock', JSON.stringify(state))
    run(2, 'list')
  }
})

test('paths typed in Windows shells reach the same field and file', (t) => {
  const { run, write, lock, file } = workspace(t)
  write('plans.json', JSON.stringify({ pro: { amount: 25, currency: 'USD' } }))
  const track = ['track', 'How much?', '--id', 'pro', '--source', 'plans.json']
  const root = 'C:/Program Files/Git'
  for (const args of [
    ['--pointer', root + '/pro/amount'],
    ['--pointer', '/pro/amount', '--expect', root + '/pro/currency=USD'],
  ]) {
    assert.match(run(2, ...track, ...args).error, /Git Bash.*Leave out its first slash/)
    assert.equal(existsSync(file('facts.lock')), false)
  }
  run(0, ...track, '--pointer', 'pro/amount', '--expect', 'pro/currency=USD')
  assert.deepEqual(JSON.parse(lock()).facts[0].rule, {
    source: 'plans.json',
    pointer: '/pro/amount',
    expect: { '/pro/currency': 'USD' },
  })

  mkdirSync(file('docs'))
  write('docs/plan.json', '{"value":1}')
  const nested = ['track', 'Nested?', '--id', 'nested', '--pointer', '/value', '--source']
  if (process.platform !== 'win32') return run(2, ...nested, '.\\docs\\plan.json')
  run(0, ...nested, '.\\docs\\plan.json')
  assert.equal(JSON.parse(lock()).facts[1].rule.source, 'docs/plan.json')
  run(2, 'track', 'Outside?', '--source', '..\\plan.json', '--pointer', '/value')
})

test('a source saved as UTF-16 is read', (t) => {
  const { run, write } = workspace(t)
  write('notes.txt', Buffer.from('\uFEFFPlan: Pro\r\nPrice: 20 €\r\n', 'utf16le'))
  run(0, 'track', 'How much?', '--source', 'notes.txt', '--line', 'Price: {value} €')
  assert.equal(run(0, 'list').facts[0].history[0].value, '20')
})

test('currency claims need evidence on new, pending and previously accepted questions', (t) => {
  const { run, write, lock, file } = workspace(t)
  const row = { input_cost_per_token: 0.000005, provider: 'openai' }
  const source = () =>
    write('models.json', JSON.stringify({ model: row, other: { currency: 'USD' } }))
  source()
  const selector = ['--source', 'models.json', '--pointer', '/model/input_cost_per_token']
  for (const label of ['USD', 'usd', 'GBP', 'CHF', 'US dollars', 'euros']) {
    const failure = run(
      2,
      'track',
      'Input cost in ' + label + ' per token?',
      ...selector,
      '--expect',
      '/other/currency=USD',
    )
    assert.match(failure.error, /Unverified currency/)
    assert(!existsSync(file('facts.lock')))
  }
  const question = 'What is the standard input cost in USD per token?'
  run(0, 'track', question, '--id', 'cost')
  const saved = lock()
  run(2, 'track', question, ...selector)
  assert.equal(lock(), saved)
  row.currency = 'USD'
  source()
  run(0, 'track', question, ...selector, '--expect', '/model/currency=USD')
  const original = lock()
  row.currency = 'EUR'
  source()
  assert.match(run(2, 'check').results[0].error, /currency.*USD.*EUR/)
  assert.equal(lock(), original)
  const legacy = JSON.parse(original)
  delete legacy.facts[0].rule.expect
  write('facts.lock', JSON.stringify(legacy))
  assert.match(run(2, 'diff').results[0].error, /Unverified currency USD/)
  assert.equal(run(2, 'update', 'cost', '--accept', 'old').reason, 'blocked')
  row.currency = 'USD'
  source()
  run(0, 'guard', 'cost', '--expect', '/model/currency=USD')
  run(0, 'check')
  run(0, 'track', 'Raw cost per token?', ...selector)
})

test('currency evidence can come from an automatic guard, a rate key, a line or a scalar', (t) => {
  const { run, write } = workspace(t)
  write(
    'plan.json',
    '{"price":20,"currency":"USD","base":"EUR","rates":{"USD":1.02},"label":"30 USD"}',
  )
  const track = (question, ptr, ...opts) =>
    run(0, 'track', question, '--source', 'plan.json', '--pointer', ptr, ...opts)
  track('Monthly price in USD?', '/price')
  track('USD per EUR?', '/rates/USD', '--expect', '/base=EUR')
  track('Posted charge in USD?', '/label')
  write('prices.txt', 'Plan costs 25 USD')
  run(0, 'track', 'Plan cost in USD?', '--source', 'prices.txt', '--line', 'Plan costs {value} USD')
  run(0, 'check')
  write(
    'plan.json',
    '{"price":20,"currency":"USD","base":"EUR","rates":{"USD":1.02},"label":"30 EUR"}',
  )
  assert.match(run(2, 'check').results[2].error, /Unverified currency USD/)
})

test('currency evidence can come from camelCase fields and a priceCurrency condition', (t) => {
  const { run, write } = workspace(t)
  write(
    'offer.json',
    '{"priceUsd":25,"USDPrice":25,"monthlyUSD":25,"price":25,"priceCurrency":"USD","price_currency":"USD"}',
  )
  const track = (code, question, ptr, ...opts) =>
    run(code, 'track', question, '--source', 'offer.json', '--pointer', ptr, ...opts)
  for (const ptr of ['/priceUsd', '/USDPrice', '/monthlyUSD']) {
    track(0, 'Price in USD at ' + ptr.slice(1).toLowerCase() + '?', ptr)
    assert.match(track(2, 'Price in EUR?', ptr).error, /Unverified currency EUR/)
  }
  for (const key of ['priceCurrency', 'price_currency']) {
    const condition = ['--expect', '/' + key + '=USD']
    assert.match(track(2, 'Price in EUR?', '/price', ...condition).error, /Unverified currency EUR/)
    track(0, 'Price in USD with ' + key + ' pinned?', '/price', ...condition)
  }
  run(0, 'check')
  assert.match(track(2, 'Unpinned price in USD?', '/price').error, /Unverified currency USD/)
})

test('stale JSON and terminal reports identify the observed change without leaking a replacement ID', (t) => {
  const { run, lock, add, plan, cwd } = workspace(t)
  plan(1)
  add('--id', 'limit')
  const saved = lock()
  plan(2)
  const old = run(1, 'diff', 'limit').review
  plan(3)
  const current = run(1, 'diff', 'limit').review
  const args = ['update', 'limit', '--accept', old]
  const result = run(2, ...args)
  assert.equal(result.reason, 'review_mismatch')
  assert.equal(result.outcome, 'rejected')
  assert.deepEqual(result.acceptedIds, [])
  assert.equal(result.selection, 'limit')
  assert.equal(result.results[0].previous.value, 1)
  assert.equal(result.results[0].value, 3)
  assert.match(result.error, /facts diff limit --offline/)
  assert(!JSON.stringify(result).includes(current))
  const p = spawnSync(process.execPath, [cli, ...args, '--offline'], { cwd, encoding: 'utf8' })
  assert.equal(p.status, 2)
  assert.equal(p.stdout, '')
  assert.match(p.stderr, /limit.*stored 1, current 3/)
  assert(!p.stderr.includes(current))
  assert.equal(run(2, 'update', 'limit').reason, 'missing_review')
  plan(1)
  assert.equal(run(2, ...args).reason, 'no_changes')
  assert.equal(saved, lock())
})

test('accepted IDs reflect only appended revisions and only appear after a successful save', (t) => {
  const { run, write, add, plan, lock, file } = workspace(t)
  plan(2)
  add('--id', 'quantity')
  write('unit.txt', 'Unit: GB')
  run(0, 'track', 'Unit?', '--id', 'unit', '--source', 'unit.txt', '--line', 'Unit: {value}')
  plan(3)
  const review = run(1, 'diff').review
  const prior = lock()
  write('.facts-write', '')
  const failed = run(2, 'update', '--accept', review)
  assert.equal(failed.outcome, undefined)
  assert.equal(lock(), prior)
  rmSync(file('.facts-write'))
  const result = run(0, 'update', '--accept', review)
  assert.equal(result.outcome, 'accepted')
  assert.equal(result.selection, null)
  assert.deepEqual(result.acceptedIds, ['quantity'])
  assert.deepEqual(
    result.results.map((r) => r.status),
    ['changed', 'unchanged'],
  )
  assert.equal(result.at, JSON.parse(lock()).facts[0].history.at(-1).at)
  assert.equal(run(2, 'update', '--accept', review).reason, 'no_changes')
  plan(4)
  write('unit.txt', 'Unit: MB')
  const batch = run(0, 'update', '--accept', run(1, 'diff').review)
  assert.deepEqual(batch.acceptedIds, ['quantity', 'unit'])
  assert.equal(run(0, 'check').outcome, undefined)
})

test('--version matches package.json', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const result = spawnSync(process.execPath, ['src/cli.js', '--version'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), version)
})
