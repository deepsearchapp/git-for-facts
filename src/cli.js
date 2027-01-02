#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { facts as tool } from './command.js'
import { load, save } from './store.js'
import { track, guard, check, update, select, search, missing, noText } from './facts.js'
import { readSource } from './source.js'

const help = `Git for Facts   /   Version the answers your agents depend on

  facts track "Question?" [--id NAME] [--source PATH_OR_URL SELECTOR]
  facts guard ID --expect /path=VALUE  Add conditions to a JSON rule
  facts guard ID --pointer /list/sku=pro/price  Name a list entry instead of its position
  facts guard ID --source PATH_OR_URL  Follow a source that moved
  facts guard ID --text "New words {value}"  Follow a page that was rewritten
  facts read PATH_OR_URL           Show the text in which --text looks
  facts read PATH_OR_URL --find "per month"  Show only the places with these words
  facts list [ID]                  Show accepted answers and pending questions
  facts check [ID]                 Check sources without writing
  facts diff [ID]                  Compare accepted and live values
  facts update [ID] --accept CODE  Recheck and accept a reviewed change
  facts history [ID]               Show accepted revisions, oldest first

Use --pointer /path/in/json, --line "Price: {value} USD" for a whole line, or
--text "Pro plan {value} per month" for a piece of a web page or document, with
some words before the value and after it. {value} is on one line. For a list or a
paragraph, write {lines} in its place, between the words before and after it.
In a JSON list, name the entry, like /plans/sku=pro/price. A position like
/plans/0 can hold another later.
Repeat --expect /path=VALUE on track with --pointer to require JSON context.
Use plain strings or JSON scalars. Price and amount pin sibling currency,
period, basis and unit when present. A failed condition blocks acceptance.
Only name a currency if the selected evidence supports it.
A question alone queues research. Repeat track with a source to resolve it.
Use --json for agents, --offline to forbid network access and --version for the version.
Run in the folder containing facts.lock. Check and diff exit 1 on changes,
2 on pending questions or errors, and 0 when current.`

function args() {
  const input = process.argv.slice(2)
  // A line of a Markdown list starts with a dash, which parseArgs takes for an option.
  for (let i = input.length - 1; i > 0; i--)
    if (/^--(?:line|text)$/.test(input[i - 1]) && /^-\s/.test(input[i]))
      input.splice(i - 1, 2, input[i - 1] + '=' + input[i])
  const { positionals, values, tokens } = parseArgs({
    args: input,
    allowPositionals: true,
    tokens: true,
    options: {
      json: { type: 'boolean' },
      offline: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
      source: { type: 'string' },
      pointer: { type: 'string' },
      line: { type: 'string' },
      text: { type: 'string' },
      find: { type: 'string', multiple: true },
      id: { type: 'string' },
      expect: { type: 'string', multiple: true },
      accept: { type: 'string' },
    },
  })
  const [command, target] = positionals
  if (values.help || command === 'help' || !input.length) return { command: 'help', values }
  if (values.version) return { command: 'version', values }
  if (
    !['track', 'guard', 'read', 'list', 'check', 'diff', 'update', 'history'].includes(command) ||
    positionals.length > 2
  ) {
    throw Error(`Unknown command or extra arguments. See ${tool} --help`)
  }
  const allowed = ['json', 'offline']
  if (command === 'read') allowed.push('find')
  if (command === 'track') allowed.push('id')
  if (command === 'track' || command === 'guard')
    allowed.push('source', 'pointer', 'line', 'text', 'expect')
  if (command === 'update') allowed.push('accept')
  const seen = new Set()
  for (const token of tokens.filter((t) => t.kind === 'option')) {
    const isRepeated = !['expect', 'find'].includes(token.name) && seen.has(token.name)
    if (!allowed.includes(token.name) || isRepeated)
      throw Error('Unexpected option --' + token.name)
    seen.add(token.name)
  }
  return { command, target, values }
}

const printable = (s) => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
const quote = (value) => JSON.stringify(value)
// Of two long texts, show the part that differs and some words around it.
function difference(value, other) {
  const isText = typeof value === 'string' && typeof other === 'string'
  if (!isText || Math.max(value.length, other.length) <= 200) return quote(value)
  let start = 0
  while (start < value.length && value[start] === other[start]) start++
  let end = 0
  const rest = Math.min(value.length, other.length) - start
  while (end < rest && value.at(-1 - end) === other.at(-1 - end)) end++
  const from = Math.max(0, start - 60)
  const to = Math.min(value.length, value.length - end + 60)
  return quote((from ? '…' : '') + value.slice(from, to) + (to < value.length ? '…' : ''))
}

// The lines that only one of two answers has, and up to three others around them.
function comparison(old, now) {
  const [a, b] = [old, now].map((value) => [value].flat())
  // common[i][j] counts the lines that a has from i on and b from j on in the same order.
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i][j] =
        a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
  const rows = []
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    const [from, start] = [i, j]
    while (i < a.length && common[i + 1][j] === common[i][j]) i++
    while (j < b.length && common[i][j + 1] === common[i][j]) j++
    const [gone, added] = [a.slice(from, i), b.slice(start, j)]
    const single = gone.length === 1 && added.length === 1
    for (const line of gone) rows.push('- ' + (single ? difference(line, added[0]) : quote(line)))
    for (const line of added) rows.push('+ ' + (single ? difference(line, gone[0]) : quote(line)))
    if (i < a.length) rows.push('  ' + quote(a[i++]))
    j++
  }
  const near = rows.map((_, i) =>
    rows.slice(Math.max(0, i - 3), i + 4).some((row) => !row.startsWith(' ')),
  )
  return rows.flatMap((row, i) => (near[i] ? row : near[i - 1] !== false ? '  …' : []))
}

const heading = (item) => '[' + item.id + '] ' + item.question
function evidence(rule) {
  const conditions = Object.entries(rule.expect ?? {}).map(
    ([path, value]) => path + '=' + quote(value),
  )
  return [rule.source, rule.pointer ?? quote(rule.line ?? rule.text), ...conditions].join('  ')
}

function showFact(fact, history) {
  console.log(heading(fact))
  if (!fact.rule) return console.log('  pending · repeat track with --source and a selector')
  console.log('  ' + evidence(fact.rule))
  for (const entry of history ? fact.history : fact.history.slice(-1)) {
    const lines = Array.isArray(entry.value) && entry.value.map((line) => '\n    ' + quote(line))
    console.log('  ' + entry.at + (lines ? lines.join('') : '  ' + quote(entry.value)))
  }
}

async function main() {
  const { command, target, values } = args()
  const json = (obj) => console.log(JSON.stringify(obj, null, 2))
  if (command === 'help') return values.json ? json({ help }) : console.log(help)
  if (command === 'version') {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
    return values.json ? json({ version }) : console.log(version)
  }
  if (command === 'read') {
    const text = await readSource(target, values.offline, true)
    const { find } = values
    if (!find) return values.json ? json({ source: target, text }) : console.log(text)
    const places = search(text, find)
    const gone = missing(text, find)
    if (values.json)
      return json({ source: target, find, places, missing: gone.length ? gone : undefined })
    console.log(places.join('\n…\n'))
    if (gone.length) console.error(noText(gone))
    return
  }
  const state = await load(command === 'track')
  const { lock } = state
  if (command === 'track' || command === 'guard') {
    const action = command === 'track' ? track : guard
    const fact = await action(lock, target, values)
    await save(state)
    if (values.json) return json(fact)
    showFact(fact, false)
    if (fact.status === 'unchanged') console.log('  The source still has this value.')
    if (fact.status === 'changed')
      console.log(
        `  The source has ${Array.isArray(fact.value) ? 'other lines' : quote(fact.value)} now. ` +
          `Review it with ${tool} diff ${fact.id}`,
      )
    if (!fact.position) return
    const { position, rule } = fact
    const list = position.slice(0, position.lastIndexOf('/'))
    const named = fact.entryPointer ?? list + '/FIELD=VALUE' + rule.pointer.slice(position.length)
    console.log('  ' + position + ' can hold another entry later. To stay with this one, run:')
    console.log(
      `  ${tool} guard ${fact.id} --pointer '${named}'` + (values.offline ? ' --offline' : ''),
    )
    return
  }
  if (command === 'history' || command === 'list') {
    const facts = select(lock, target)
    if (values.json) return json({ facts })
    for (const f of facts) showFact(f, command === 'history')
    return
  }
  const writing = command === 'update'
  const result = writing
    ? await update(lock, target, values)
    : await check(lock, target, values.offline)
  if (writing && result.code !== 0) {
    process.exitCode = result.code
    if (values.json) return console.error(JSON.stringify(result))
    console.error('facts: ' + printable(result.error))
    for (const r of result.results) {
      if (r.status === 'changed')
        console.error(
          '  [' + r.id + '] stored ' + quote(r.previous.value) + ', current ' + quote(r.value),
        )
    }
    return
  }
  if (writing) await save(state)
  process.exitCode = result.code
  if (values.json) return json(result)
  for (const r of result.results) {
    if (command === 'diff' && r.status === 'unchanged') continue
    const label = writing && r.status === 'changed' ? 'accepted' : r.status
    console.log(label + '  ' + heading(r))
    if (r.rule && r.status !== 'unchanged') console.log('  ' + evidence(r.rule))
    if (r.error) console.log('  ' + printable(r.error))
    if (r.status === 'changed') {
      if (r.position && !writing) console.log('  ' + r.position + ' may hold another entry now')
      for (const row of comparison(r.previous.value, r.value)) console.log(row)
    }
  }
  if (!writing && result.review) {
    console.log(
      `\nReview, then run: ${tool} update ` +
        (target ? target + ' ' : '') +
        '--accept ' +
        result.review +
        (values.offline ? ' --offline' : ''),
    )
  } else if (result.code === 2) {
    console.log('\nReview blocked. Resolve errors or check a single ID.')
    if (result.results.some((r) => r.error && /^(HTTP (30|404|410)|No match)/.test(r.error)))
      console.log(
        `If a source moved or was rewritten, run ${tool} guard ID with --source or --text.`,
      )
  } else if (!writing) {
    console.log('All selected facts are current.')
  }
}

main()
  .catch((error) => {
    const message = printable(error.message)
    if (process.argv.slice(2).includes('--json'))
      console.error(JSON.stringify({ code: 2, error: message }))
    else console.error('facts: ' + message)
    process.exitCode = 2
  })
  // A proxy can keep the connection of a request that timed out for minutes, and Node.js would wait for that.
  .finally(() => process.stdout.write('', () => process.exit()))
