import { createHash } from 'node:crypto'
import { clean, sourceName, readSource } from './source.js'

const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16)
const slot = '{value}'
const record = (obj) => obj && typeof obj === 'object' && !Array.isArray(obj)
const fields = (obj, keys) =>
  record(obj) &&
  Object.keys(obj).length === keys.split(' ').length &&
  keys.split(' ').every((k) => Object.hasOwn(obj, k))

function validatePointer(path) {
  if (!clean(path, 'JSON pointer').startsWith('/') || /~(?![01])/.test(path))
    throw Error('Use a JSON pointer like /plan/monthly')
}

function typedPointer(path) {
  if (/^[a-z]:[\\/]/i.test(path))
    throw Error(
      'Git Bash turned the JSON pointer into a Windows path. Leave out its first slash, like plan/monthly',
    )
  return path.startsWith('/') ? path : '/' + path
}

function rule(source, pointer, line, expect) {
  if ((pointer === undefined) === (line === undefined))
    throw Error('Choose one of --pointer or --line')
  source = sourceName(source)
  if (pointer !== undefined) {
    validatePointer(pointer)
    if (expect === undefined) return { source, pointer }
    if (!record(expect) || !Object.keys(expect).length) throw Error('Invalid JSON conditions')
    for (const [path, value] of Object.entries(expect)) {
      validatePointer(path)
      if (path === pointer) throw Error('A condition cannot pin the tracked answer')
      scalar(value)
    }
    return { source, pointer, expect }
  }
  if (expect !== undefined) throw Error('--expect requires --pointer')
  if (
    clean(line, 'Line template').split(slot).length !== 2 ||
    line.trim() === slot ||
    line.trim() !== line
  ) {
    throw Error('Use a whole line with one {value} and some fixed text')
  }
  return { source, line }
}

function scalar(value) {
  if (typeof value === 'string') return clean(value, 'Answer', 1024)
  if (
    typeof value === 'boolean' ||
    (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)
  )
    return value
  throw Error('Expected a string, safe number or boolean at the selected path')
}

// Compare decimal significands before accepting a number parsed as a JS double.
function decimal(text) {
  const [base, power = '0'] = text.toLowerCase().split('e')
  const digits = base.replace(/[-.]/g, '').replace(/^0+/, '')
  if (!digits) return '0'
  const significant = digits.replace(/0+$/, '')
  const exponent =
    Number(power) - (base.split('.')[1]?.length ?? 0) + digits.length - significant.length
  return [base.startsWith('-'), significant, exponent].join('/')
}

// JSON.parse keeps only the last duplicate key. Scan valid JSON tokens as well
// so that two competing answers never silently collapse to one.
function uniqueKeys(data) {
  const objects = []
  for (const [token] of data.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') objects.push(new Set())
    else if (token === '}') objects.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1))
      const keys = objects.at(-1)
      if (keys.has(key)) throw Error('Ambiguous JSON with duplicate keys')
      keys.add(key)
    }
  }
}

export function parseDocument(data) {
  let parsed
  try {
    parsed = JSON.parse(data, (_key, value, ctx) => {
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || decimal(String(value)) !== decimal(ctx.source))
      )
        return NaN
      return value
    })
  } catch {
    throw Error('Invalid JSON source')
  }
  uniqueKeys(data)
  return parsed
}

function conditions(args, existing = {}) {
  if (!args) return undefined
  const expect = { ...existing }
  for (const arg of args) {
    const split = arg.indexOf('=')
    if (split < 1) throw Error('Use --expect /path=VALUE')
    const path = typedPointer(arg.slice(0, split))
    validatePointer(path)
    if (Object.hasOwn(expect, path)) throw Error('Already guarded or duplicate condition: ' + path)
    const raw = arg.slice(split + 1)
    const literal = /^(?:true|false|null)$|^["[{]|^-?\d/.test(raw)
    try {
      expect[path] = scalar(literal ? parseDocument(raw) : raw)
    } catch {
      throw Error(
        `Invalid --expect value for ${path}. Use a safe number, boolean or string. ` +
          `Quote dates as JSON strings, e.g. --expect '/date="2025-01-06"'.` +
          (process.platform === 'win32'
            ? ` Windows PowerShell 5.1 needs --expect '/date=\\"2025-01-06\\"'.`
            : ''),
      )
    }
  }
  return expect
}

function resolvePointer(item, pointer) {
  for (const part of pointer.slice(1).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
    if (
      (!record(item) && !Array.isArray(item)) ||
      !Object.hasOwn(item, key) ||
      (Array.isArray(item) && !/^(0|[1-9]\d*)$/.test(key))
    ) {
      throw Error('JSON pointer no longer resolves: ' + pointer)
    }
    item = item[key]
  }
  return item
}

function pinnedValue(doc, path) {
  try {
    return scalar(resolvePointer(doc, path))
  } catch (err) {
    throw Error('Invalid context at ' + path + ': ' + err.message)
  }
}

// Only baseline creation may infer conditions. Never learn new terms on a recheck.
function readJSON(doc, selector, baseline = false) {
  const { pointer } = selector
  const value = scalar(resolvePointer(doc, pointer))
  for (const [path, expected] of Object.entries(selector.expect ?? {})) {
    const actual = pinnedValue(doc, path)
    if (actual !== expected)
      throw Error(
        'Context changed at ' +
          path +
          ': expected ' +
          JSON.stringify(expected) +
          ', got ' +
          JSON.stringify(actual),
      )
  }
  if (/\/(amount|price)$/i.test(pointer)) {
    const parent = pointer.slice(0, pointer.lastIndexOf('/'))
    const object = parent ? resolvePointer(doc, parent) : doc
    for (const key of ['currency', 'period', 'basis', 'unit']) {
      const path = parent + '/' + key
      if (!Object.hasOwn(object, key) || Object.hasOwn(selector.expect ?? {}, path)) continue
      if (!baseline)
        throw Error('Unverified context at ' + path + '. Use facts guard ID --expect /path=VALUE')
      selector.expect ??= {}
      selector.expect[path] = pinnedValue(doc, path)
    }
  }
  return value
}

export function extract(data, selector) {
  if (selector.pointer !== undefined) return readJSON(parseDocument(data), selector)
  const [before, after] = selector.line.split(slot)
  let match
  for (const raw of data.split(/\r\n?|\n/)) {
    const line = raw.trim()
    if (
      !line.startsWith(before) ||
      !line.endsWith(after) ||
      line.length < before.length + after.length
    )
      continue
    if (match !== undefined) throw Error('Multiple matching lines. Use a unique template')
    match = line.slice(before.length, line.length - after.length)
  }
  if (match === undefined) throw Error('No matching line')
  return scalar(match)
}

// Check explicit monetary labels against evidence that is rechecked on every read.
// Do not treat a provider name, an unrelated field or a dollar sign as proof of USD.
const currencyCodes = new Set(Intl.supportedValuesOf('currency'))
const commonCurrency = /^(usd|eur|gbp|jpy|cad|aud|cny|inr)$/i
function currencies(text) {
  const labels = new Set()
  for (const word of text.split(/[^a-zA-Z]+/)) {
    if (currencyCodes.has(word)) labels.add(word)
    if (commonCurrency.test(word)) labels.add(word.toUpperCase())
  }
  if (/\bU\.?S\.? dollars?\b/i.test(text)) labels.add('USD')
  if (/\beuros?\b/i.test(text)) labels.add('EUR')
  return labels
}

function verifyCurrency(question, rule, value) {
  const { pointer, line, expect = {} } = rule
  const claims = currencies(question)
  if (!claims.size) return
  const field = pointer?.split('/').at(-1)
  // Field names such as priceUsd or USDPrice join the code to other words.
  const words = field?.replace(/([a-z])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$& ')
  const evidence = currencies(line ?? words)
  if (typeof value === 'string') {
    for (const code of currencies(value)) evidence.add(code)
  }
  for (const [path, unit] of Object.entries(expect)) {
    if (typeof unit !== 'string') continue
    // A currency on a different product is not evidence for this answer.
    if (!pointer.startsWith(path.slice(0, path.lastIndexOf('/') + 1))) continue
    const key = path.split('/').at(-1)
    if (
      /^((price_?)?currency(_?code)?|unit|denomination)$/i.test(key) ||
      (key === 'base' && currencyCodes.has(field))
    ) {
      for (const code of currencies(unit)) evidence.add(code)
    }
  }
  for (const code of claims) {
    // Codes can also be ordinary words or acronyms, e.g. ALL or CAD.
    if (
      !/^(USD|EUR|GBP|JPY)$/.test(code) &&
      !/price|cost|amount|currency|exchange rate|fee|per token/i.test(question + ' ' + pointer) &&
      !currencyCodes.has(field)
    )
      continue
    if (!evidence.has(code))
      throw Error(
        'Unverified currency ' +
          code +
          '. Pin a matching currency field with --expect, track the raw value without a currency label, or leave the question pending.',
      )
  }
}

function questionKey(question) {
  return clean(question, 'Question').trim().toLowerCase()
}

export function validate(lock) {
  if (
    !fields(lock, 'facts version') ||
    lock.version !== 1 ||
    !Array.isArray(lock.facts) ||
    !lock.facts.length
  ) {
    throw Error('Invalid facts.lock or unsupported version')
  }
  const ids = new Set(),
    questions = new Set()
  for (const f of lock.facts) {
    if (
      !fields(f, 'history id question rule') ||
      typeof f.id !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(f.id) ||
      ids.has(f.id) ||
      questions.has(questionKey(f.question)) ||
      !Array.isArray(f.history)
    ) {
      throw Error('Invalid or duplicate fact')
    }
    ids.add(f.id)
    questions.add(questionKey(f.question))
    if (f.rule === null && !f.history.length) continue
    if (
      (!fields(f.rule, 'pointer source') &&
        !fields(f.rule, 'expect pointer source') &&
        !fields(f.rule, 'line source')) ||
      !f.history.length ||
      rule(f.rule.source, f.rule.pointer, f.rule.line, f.rule.expect).source !== f.rule.source
    ) {
      throw Error('Invalid rule or history for ' + f.id)
    }
    for (const entry of f.history) {
      if (
        !fields(entry, 'at value') ||
        typeof entry.at !== 'string' ||
        new Date(entry.at).toISOString() !== entry.at
      )
        throw Error('Invalid revision for ' + f.id)
      scalar(entry.value)
      if (f.rule.line && typeof entry.value !== 'string')
        throw Error('Text answers must be strings')
    }
  }
  return lock
}

export function select(lock, id) {
  if (id === undefined) return lock.facts
  const fact = lock.facts.find((f) => f.id === id)
  if (!fact) throw Error('Unknown fact ' + id)
  return [fact]
}

export async function track(lock, question, options) {
  const key = questionKey(question)
  const existing = lock.facts.find((f) => questionKey(f.question) === key)
  const id = options.id ?? existing?.id ?? hash(key).slice(0, 10)
  if (
    existing?.rule ||
    (existing && id !== existing.id) ||
    (!existing && lock.facts.some((f) => f.id === id))
  ) {
    throw Error('Already tracked. Use check to review changes or choose a distinct question and ID')
  }
  const f = existing ?? { id, question: question.trim(), rule: null, history: [] }
  if (!existing) lock.facts.push(f)
  validate(lock)
  if (options.expect && !options.pointer) throw Error('--expect requires --pointer')
  if (options.source !== undefined || options.line !== undefined || options.pointer !== undefined) {
    const pointer = options.pointer && typedPointer(options.pointer)
    const selector = rule(options.source, pointer, options.line, conditions(options.expect))
    const data = await readSource(selector.source, options.offline)
    const value = selector.pointer
      ? readJSON(parseDocument(data), selector, true)
      : extract(data, selector)
    verifyCurrency(f.question, selector, value)
    f.rule = selector
    f.history.push({ at: new Date().toISOString(), value })
  } else if (existing) {
    throw Error('Question pending. Repeat track with --source and a selector')
  }
  return f
}

export async function guard(lock, id, options) {
  if (!id || !options.expect?.length) throw Error('Use facts guard ID --expect /path=VALUE')
  const fact = select(lock, id)[0]
  if (!fact.rule?.pointer) throw Error('Only JSON pointer rules can be guarded')
  const { source, pointer, expect } = fact.rule
  const next = rule(source, pointer, undefined, conditions(options.expect, expect))
  const value = extract(await readSource(source, options.offline), next)
  verifyCurrency(fact.question, next, value)
  fact.rule = next
  return fact
}

export async function check(lock, id, offline, read = readSource) {
  const cache = new Map()
  const results = []
  for (const fact of select(lock, id)) {
    const { rule, question, history } = fact
    const item = { id: fact.id, question, rule }
    if (!rule) {
      results.push({ ...item, status: 'pending', error: 'Needs a source and selector' })
      continue
    }
    const previous = history.at(-1)
    try {
      if (!cache.has(rule.source)) cache.set(rule.source, read(rule.source, offline))
      const value = extract(await cache.get(rule.source), rule)
      verifyCurrency(question, rule, value)
      const status = value === previous.value ? 'unchanged' : 'changed'
      results.push({ ...item, status, previous, value })
    } catch (error) {
      results.push({ ...item, status: 'unavailable', previous, error: error.message })
    }
  }
  const changes = results.filter((r) => r.status === 'changed')
  const blocked = results.some((r) => r.error)
  // Bind the proposed change to its scope, history, selector and observed values.
  // Never persist a cache or apply a value from an untrusted review file.
  const review = !blocked && changes.length ? hash([id, select(lock, id), changes]) : null
  return { results, review, code: blocked ? 2 : changes.length ? 1 : 0 }
}

export async function update(lock, id, options) {
  const selection = id ?? null
  const diff = 'facts diff' + (id ? ' ' + id : '') + (options.offline ? ' --offline' : '')
  const reject = (reason, error, results = []) => ({
    code: 2,
    outcome: 'rejected',
    acceptedIds: [],
    selection,
    reason,
    error,
    results,
  })
  select(lock, id)
  if (!options.accept)
    return reject('missing_review', 'Missing --accept. Run ' + diff + ' and review the changes.')
  const report = await check(lock, id, options.offline)
  if (report.review !== options.accept) {
    const { results } = report
    const failure = results.find((r) => r.error)
    if (failure)
      return reject(
        'blocked',
        'Review blocked for ' + failure.id + ': ' + failure.error + '. Recheck with ' + diff,
        results,
      )
    const scope = id ?? 'the whole lockfile'
    if (!report.review)
      return reject(
        'no_changes',
        'No changes to accept for ' + scope + '. The selected values match the lockfile.',
        results,
      )
    return reject(
      'review_mismatch',
      'Review ID does not match the current changes for ' +
        scope +
        '. The selection, rules, history or values may differ. Run ' +
        diff +
        ' and request fresh approval.',
      results,
    )
  }
  const at = new Date().toISOString()
  const acceptedIds = []
  for (const item of report.results) {
    if (item.status !== 'changed') continue
    select(lock, item.id)[0].history.push({ at, value: item.value })
    acceptedIds.push(item.id)
  }
  return { ...report, at, code: 0, outcome: 'accepted', acceptedIds, selection }
}
