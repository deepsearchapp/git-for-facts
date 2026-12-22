import test from 'node:test'
import assert from 'node:assert/strict'
import { readSource } from '../src/source.js'
import { extract } from '../src/facts.js'

test('read an actual public registry record', async () => {
  const document = await readSource('https://registry.npmjs.org/express/latest')
  assert.equal(extract(document, { pointer: '/name' }), 'express')
  assert.match(extract(document, { pointer: '/version' }), /^\d+\.\d+\.\d+/)
})
