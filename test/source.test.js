import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extract, check, validate } from '../src/facts.js'
import { publicAddress, sourceName } from '../src/source.js'

test('pointers decode escapes, respect array indices, and preserve scalar types', () => {
  const data = '{"a/b":{"~":[false,0,"0",1.25,{}]},"__proto__":true}'
  const at = (pointer) => extract(data, { pointer })
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => at('/a~1b/~0/' + i)),
    [false, 0, '0', 1.25],
  )
  assert.equal(at('/__proto__'), true)
  for (const p of ['/a~1b/~0/01', '/a~1b/~0/length', '/a~1b/~0/4', '/toString', '/missing']) {
    assert.throws(() => at(p))
  }
})

test('lossy numbers, empty answers and terminal controls fail closed', () => {
  for (const v of [
    'null',
    '""',
    '"\\u001b"',
    '9007199254740993',
    '0.1234567890123456789',
    '1e-400',
    '1e400',
  ]) {
    assert.throws(() => extract('{"n":' + v + '}', { pointer: '/n' }))
  }
  assert.equal(extract('{"n":1.20e2}', { pointer: '/n' }), 120)
  assert.equal(extract('{"n":1e-7}', { pointer: '/n' }), 1e-7)
})

test('line selectors are literal and replacements cannot run code', () => {
  const line = '[Pro]+ {value}.'
  assert.equal(extract('A\r\n [Pro]+ $(echo hi). \r\nB', { line }), '$(echo hi)')
  assert.throws(() => extract('Pro+ 10.', { line }))
  assert.throws(() => extract('[Pro]+ .', { line }))
})

test('an address can have parameters, but not one for a secret', () => {
  const address = 'https://example.com/data?format=json&geo=DE&SERIES_KEY=EXR.D.USD'
  assert.equal(sourceName(address), address)
  for (const name of ['pageToken', 'X-Amz-Signature', 'subscription-key', 'PHPSESSID', 'appid'])
    assert.throws(
      () => sourceName(`https://example.com/data?format=json&${name}=hunter2`),
      (error) => error.message.includes(`"${name}"`) && !error.message.includes('hunter2'),
    )
})

test('only public HTTPS sources without credentials', async () => {
  for (const url of [
    'http://example.com',
    'https://u:p@example.com',
    'https://@example.com',
    'https://u@example.com/@scope/name',
    'https://example.com:8080',
    'https://example.com?a=b#key',
    'https://example.com?api_key=b',
    'https://example.com/?a=b&password=c',
    'https://u:p@example.com?a=b',
    'https://example.com/#key',
    'https://127.1',
    'https://[::1]',
    'https://localhost',
  ]) {
    assert.throws(() => sourceName(url))
  }
  const lookup =
    (...ips) =>
    async () =>
      ips.map((address) => ({ address, family: 4 }))
  for (const ip of [
    '0.0.0.0',
    '127.0.0.2',
    '10.0.0.1',
    '169.254.169.254',
    '172.16.1.1',
    '192.168.1.1',
    '100.64.0.1',
    '224.0.0.1',
  ]) {
    await assert.rejects(publicAddress('test', lookup('1.1.1.1', ip)))
  }
  assert.equal(await publicAddress('test', lookup('1.1.1.1')), '1.1.1.1')
})

test('an @ in the path is not a credential', () => {
  for (const url of [
    'https://registry.npmjs.org/@types/node/latest',
    'https://unpkg.com/react@18.2.0/package.json',
  ]) {
    assert.equal(sourceName(url), url)
  }
})

test('one read per source per run and no churn on unrelated content', async () => {
  const lock = validate({
    version: 1,
    facts: ['a', 'b'].map((id) => ({
      id,
      question: id,
      rule: { source: 'data.json', pointer: '/' + id },
      history: [{ at: '2020-01-01T00:00:00.000Z', value: 1 }],
    })),
  })
  let reads = 0
  const run = (other) =>
    check(lock, undefined, true, async () => {
      reads++
      return JSON.stringify({ a: 1, b: '1', other })
    })
  const first = await run(1)
  assert.equal(reads, 1)
  assert.deepEqual(
    first.results.map((r) => r.status),
    ['unchanged', 'changed'],
  )
  assert.equal((await run(2)).review, first.review)
})

test('duplicate keys are ambiguous even when escaped or nested', () => {
  const pick = (input) => extract(input, { pointer: '/plan/name' })
  assert.throws(() => pick('{"plan":{"name":"A","n\\u0061me":"B"}}'), /duplicate/)
  assert.equal(pick('{"plan":{"name":"A"},"old":{"name":"B"},"text":"{\\\"name\\\":false}"}'), 'A')
})
