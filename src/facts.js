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

const oneLine = (text) => text?.trim().replace(/\s+/g, ' ')

function rule({ source, pointer, line, text, expect }) {
  if ([pointer, line, text].filter((selector) => selector !== undefined).length !== 1)
    throw Error('Choose one of --pointer, --line or --text')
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
  if (text !== undefined) {
    const parts = clean(text, 'Text').split(slot)
    if (parts.length !== 2 || !/[\p{L}\p{N}]/u.test(parts[0]))
      throw Error('Use a piece of the text with one {value} and the words before it')
    return { source, text }
  }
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

function conditions(args, pointer, existing = {}) {
  if (!args) return undefined
  const expect = { ...existing }
  const tracked = pointer.split('/')
  for (const arg of args) {
    const typed = typedPointer(arg)
    // Parts shared with the pointer can name a list entry, like sku=pro in /offers/sku=pro/unit=GB
    const parts = typed.split('/')
    const shared = parts.slice(
      0,
      parts.findIndex((part, i) => part !== tracked[i]),
    )
    const split = typed.indexOf('=', shared.join('/').length)
    if (split < 2) throw Error('Use --expect /path=VALUE')
    const path = typed.slice(0, split)
    validatePointer(path)
    if (Object.hasOwn(expect, path)) throw Error('Already guarded or duplicate condition: ' + path)
    const raw = typed.slice(split + 1)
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

const segments = (pointer) =>
  pointer
    .slice(1)
    .split('/')
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'))
const join = (parts) =>
  parts.map((part) => '/' + part.replaceAll('~', '~0').replaceAll('/', '~1')).join('')
const has = (item, key) =>
  (record(item) || (Array.isArray(item) && /^(0|[1-9]\d*)$/.test(key))) && Object.hasOwn(item, key)

// In a list, sku=pro stands for the one entry whose sku is pro.
const named = (part) => /^([^=]+)=(.*)$/.exec(part)?.slice(1)
function nameOf(entry, field) {
  const value = has(entry, field) ? entry[field] : null
  if (value !== null && typeof value !== 'object' && !Number.isNaN(value)) return String(value)
}

function step(item, part, pointer) {
  const [field, name] = (Array.isArray(item) && named(part)) || []
  if (!field) {
    if (!has(item, part)) throw Error('JSON pointer no longer resolves: ' + pointer)
    return item[part]
  }
  const found = item.filter((entry) => nameOf(entry, field) === name)
  if (found.length === 1) return found[0]
  throw Error((found.length ? 'Several list entries have ' : 'No list entry has ') + part)
}

const resolvePointer = (doc, pointer) =>
  segments(pointer).reduce((item, part) => step(item, part, pointer), doc)

// Another entry can move to a list position. Find the last position on the path and a pointer
// that names the entries instead. People paste it into a shell, so only offer plain names.
const naming = 'id _id uuid guid sku slug key code symbol identifier name title url uri'.split(' ')
const plain = /^[\p{L}\p{M}\p{N} _.:,+/#?=%@()!*–—-]+$/u
function position(doc, pointer) {
  const parts = segments(pointer)
  const path = []
  let list = doc
  let found
  for (const [i, part] of parts.entries()) {
    const item = step(list, part, pointer)
    path.push(part)
    if (Array.isArray(list) && record(item) && !named(part)) {
      const others = list.filter((entry) => entry !== item)
      const keys = Object.keys(item)
      // Entries without such a field often start with their name, like {"cycle":"22","eol":…}.
      const field = naming
        .map((word) => keys.find((key) => key.toLowerCase() === word))
        .concat(others.length && typeof item[keys[0]] === 'string' ? keys[0] : [])
        .find((key) => {
          const name = nameOf(item, key)
          return (
            key !== parts[i + 1] &&
            name?.trim() &&
            name.length <= 200 &&
            plain.test(name) &&
            others.every((entry) => nameOf(entry, key) !== name)
          )
        })
      if (field) path[i] = field + '=' + item[field]
      found = { position: join(parts.slice(0, i + 1)) }
    }
    list = item
  }
  const entryPointer = join(path)
  return found && entryPointer !== pointer ? { ...found, entryPointer } : found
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

// People copy words from a browser, from Markdown or from another tool. So line breaks, spaces,
// capital letters, the marks of Markdown, the ¶ that some pages put after a heading and the form
// of quotation marks and dashes don't matter.
const marks = '\\s|*`¶'
const gap = '[' + marks + ']*'
const alike = ["'‘’‚‛ʼ′", '"“”„‟″', '-‐‑‒–—−', 'iıİI']
const literal = (text) =>
  [...text.replace(new RegExp('[' + marks + ']+', 'g'), '')]
    .map((character) => {
      const group = alike.find((characters) => characters.includes(character))
      return group
        ? '[' + group.replace('-', '\\-') + ']'
        : character.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')
    })
    .join(gap)

// Not in the middle of a word, so that Pro is not the beginning of Product.
const edge = '(?<![\\p{L}\\p{N}](?=[\\p{L}\\p{N}]))'

function valuesIn(data, template, edge) {
  const [before, after] = template.split(slot)
  const start = new RegExp(edge + literal(before) + (/\s$/.test(before) ? edge : ''), 'giu')
  // A bullet or a dash in front of the value is not a minus sign.
  const value = '(?:[-–—•·]\\s+)?([^' + marks + '](?:[^\\n]{0,198}?[^' + marks + '])??)'
  const end = literal(after)
  const rest = new RegExp(gap + value + gap + (end ? end + edge : '(?=\\n|$)'), 'iuy')
  const places = [...data.matchAll(start)].map(({ 0: found, index }) => {
    rest.lastIndex = index + found.length
    const value = rest.exec(data)?.[1]
    return { index, value, end: rest.lastIndex }
  })
  // If the words before the value come again before it, the later ones belong to it.
  const nearest = places.filter((place, i) => !(places[i + 1]?.index < place.end))
  return new Set(nearest.flatMap(({ value }) => value ?? []))
}

function findText(data, template) {
  let values = valuesIn(data, template, edge)
  // Some pages have no space between two words.
  if (!values.size) values = valuesIn(data, template, '')
  if (values.size === 1) return [...values][0]
  if (values.size) {
    const some = [...values].slice(0, 3).map((value) => JSON.stringify(value))
    throw Error(
      'The text has several values: ' +
        some.join(', ') +
        '. Add more of the words before the value',
    )
  }
  // Say how far the template fits, and what the source has there instead.
  const words = template.split(slot)[0].trim().split(/\s+/)
  while (words.length) {
    const found = new RegExp(edge + literal(words.join(' ')) + edge, 'iu').exec(data)
    if (found) {
      const next = data.slice(found.index + found[0].length, found.index + found[0].length + 200)
      throw Error(
        'No matching text. After "' +
          words.join(' ') +
          '" the source has "' +
          next.trim().replace(/\s+/g, ' ').slice(0, 100) +
          '"',
      )
    }
    words.pop()
  }
  throw Error('No matching text')
}

export function extract(data, selector) {
  if (selector.pointer !== undefined) return readJSON(parseDocument(data), selector)
  if (selector.text !== undefined) return scalar(findText(data, selector.text))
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
  const { pointer, line, text, expect = {} } = rule
  const claims = currencies(question)
  if (!claims.size) return
  const field = pointer?.split('/').at(-1)
  // Field names such as priceUsd or USDPrice join the code to other words.
  const words = field?.replace(/([a-z])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$& ')
  const evidence = currencies(line ?? text ?? words)
  if (typeof value === 'string') {
    for (const code of currencies(value)) evidence.add(code)
  }
  // A list entry named by its currency has that currency.
  const parts = pointer ? segments(pointer) : []
  const entries = parts.flatMap((part, i) => {
    const [key, name] = named(part) ?? []
    return key ? [[join([...parts.slice(0, i + 1), key]), name]] : []
  })
  for (const [path, unit] of [...Object.entries(expect), ...entries]) {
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
        !fields(f.rule, 'line source') &&
        !fields(f.rule, 'source text')) ||
      !f.history.length ||
      rule(f.rule).source !== f.rule.source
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
      if (!f.rule.pointer && typeof entry.value !== 'string')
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
    throw Error(
      'Already tracked. Use check to review changes, guard to follow a source that moved, ' +
        'or choose a distinct question and ID',
    )
  }
  const f = existing ?? { id, question: question.trim(), rule: null, history: [] }
  if (!existing) lock.facts.push(f)
  validate(lock)
  if (options.expect && !options.pointer) throw Error('--expect requires --pointer')
  const { source, line } = options
  const text = oneLine(options.text)
  if ([source, line, text, options.pointer].some((option) => option !== undefined)) {
    const pointer = options.pointer && typedPointer(options.pointer)
    const expect = conditions(options.expect, pointer)
    const selector = rule({ source, pointer, line, text, expect })
    const data = await readSource(selector.source, options.offline, text !== undefined)
    const doc = selector.pointer && parseDocument(data)
    const value = doc === undefined ? extract(data, selector) : readJSON(doc, selector, true)
    verifyCurrency(f.question, selector, value)
    f.rule = selector
    f.history.push({ at: new Date().toISOString(), value })
    return doc === undefined ? f : { ...f, ...position(doc, pointer) }
  } else if (existing) {
    throw Error('Question pending. Repeat track with --source and a selector')
  }
  return f
}

// Replace list positions in a rule by names. Conditions on the same entry move along.
function rename({ pointer, expect }, next) {
  const [from, to] = [pointer, next].map((path) => path.split('/'))
  if (
    from.length !== to.length ||
    from.some((part, i) => part !== to[i] && !(/^\d+$/.test(part) && named(to[i])))
  )
    throw Error('Only replace list positions in ' + pointer + ' by names like sku=pro')
  const move = ([path, value]) => {
    const parts = path.split('/')
    const end = parts.findIndex((part, i) => part !== from[i])
    return [[...to.slice(0, end), ...parts.slice(end)].join('/'), value]
  }
  return { pointer: next, expect: expect && Object.fromEntries(Object.entries(expect).map(move)) }
}

// Change how a fact is read and keep its history.
export async function guard(lock, id, options) {
  const names = ['source', 'pointer', 'line', 'text', 'expect']
  const given = names.filter((name) => options[name] !== undefined)
  if (!id || !given.length)
    throw Error(
      'Use facts guard ID with --expect /path=VALUE, --pointer /list/name=VALUE/field, ' +
        '--source PATH_OR_URL or --text',
    )
  const fact = select(lock, id)[0]
  const { rule: old, question, history } = fact
  if (!old) throw Error('Question pending. Repeat track with --source and a selector')
  const isJson = old.pointer !== undefined
  const other = given.find((name) => (isJson ? /line|text/ : /pointer|expect/).test(name))
  const kind = isJson ? 'text' : 'JSON'
  if (other)
    throw Error('--' + other + ' needs a fact read from ' + kind + '. Track another question')
  let { pointer, expect, line, text } = old
  if (given.includes('pointer')) ({ pointer, expect } = rename(old, typedPointer(options.pointer)))
  if (options.expect) expect = conditions(options.expect, pointer, expect)
  if (given.includes('line') || given.includes('text')) ({ line, text } = options)
  const source = options.source ?? old.source
  const next = rule({ source, pointer, expect, line, text: oneLine(text) })
  const data = await readSource(next.source, options.offline, text !== undefined)
  const value = extract(data, next)
  verifyCurrency(question, next, value)
  fact.rule = next
  // Another value is only shown here. Accepting it takes a review.
  return value === history.at(-1).value ? fact : { ...fact, changed: value }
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
      const asText = rule.text !== undefined
      const key = rule.source + (asText ? ' as text' : '')
      if (!cache.has(key)) cache.set(key, read(rule.source, offline, asText))
      const data = await cache.get(key)
      const value = extract(data, rule)
      verifyCurrency(question, rule, value)
      const changed = value !== previous.value
      const place = changed && rule.pointer && position(parseDocument(data), rule.pointer)
      results.push({
        ...item,
        status: changed ? 'changed' : 'unchanged',
        previous,
        value,
        ...(place && { position: place.position }),
      })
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
