import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  cpSync,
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
import { execSync, spawnSync } from 'node:child_process'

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

test('a number on a web page is followed by the words around it', (t) => {
  const { run, write, lock, cwd } = workspace(t)
  const page = (price) =>
    write('page.html', '<h2>Pro</h2><p>For teams <b>' + price + '</b> per seat</p>')
  page('$20')
  assert.equal(run(0, 'read', 'page.html').text, 'Pro\nFor teams $20 per seat')
  const places = ['Pro\nFor teams $20 per seat']
  assert.deepEqual(run(0, 'read', 'page.html', '--find', 'seat', '--find', 'month'), {
    ...{ source: 'page.html', find: ['seat', 'month'], places, missing: ['month'] },
  })
  assert.match(run(2, 'read', 'page.html', '--find', 'month').error, /No text with "month"/)
  const search = (...words) => {
    const find = words.flatMap((word) => ['--find', word])
    return spawnSync(process.execPath, [cli, 'read', 'page.html', ...find], {
      cwd,
      encoding: 'utf8',
    })
  }
  const { status, stdout, stderr } = search('month', 'seat', '2')
  assert.deepEqual([status, stdout], [0, 'Pro\nFor teams $20 per seat\n'])
  assert.equal(stderr, 'No text with "month" or "2"\n')
  assert.equal(search('seat', 'FOR teams').stderr, '')
  assert.match(run(2, 'list', '--find', 'seat').error, /Unexpected option --find/)
  const text = 'Pro For teams {value} per seat'
  const fact = run(0, 'track', 'Pro?', '--id', 'pro', '--source', 'page.html', '--text', text)
  assert.deepEqual(fact.rule, { source: 'page.html', text })
  assert.equal(fact.history[0].value, '$20')
  write('page.html', '<table><tr><td>PRO<td>For teams<td>$20<td>per seat</table>')
  assert.equal(run(0, 'check').results[0].status, 'unchanged')
  page('$25')
  const saved = lock()
  const { review, results } = run(1, 'diff')
  assert.deepEqual([results[0].previous.value, results[0].value], ['$20', '$25'])
  assert.equal(lock(), saved)
  run(0, 'update', '--accept', review)
  // Windows PowerShell saves text as UTF-16.
  write('page.html', Buffer.from('\ufeff<h2>Pro</h2><p>For teams $25 per seat', 'utf16le'))
  assert.equal(run(0, 'check').results[0].status, 'unchanged')
  write('page.html', '<h2>Pro</h2><p>Ask us')
  const gone = run(2, 'check').results[0]
  assert.equal(gone.status, 'unavailable')
  assert.match(gone.error, /The closest place has "Pro Ask us"/)
})

test('a fact follows a page that moved or was rewritten and keeps its history', (t) => {
  const { run, write, lock, file, cwd } = workspace(t)
  write('old.html', '<p>Pro costs $20 per seat')
  const words = ['--text', 'Pro costs {value} per seat']
  const fact = run(0, 'track', 'Pro?', '--id', 'pro', '--source', 'old.html', ...words)
  rmSync(file('old.html'))
  write('new.html', '<h1>Pro costs $20 per seat</h1>')
  const moved = run(0, 'guard', 'pro', '--source', 'new.html')
  const rule = { ...fact.rule, source: 'new.html' }
  assert.deepEqual(moved, { ...fact, rule, status: 'unchanged', value: '$20' })
  assert.equal(run(0, 'check').results[0].status, 'unchanged')
  write('new.html', '<p>Pro plan: $25 for each seat')
  const text = spawnSync(process.execPath, [cli, 'check'], { cwd, encoding: 'utf8' }).stdout
  assert.match(text, /No matching text[^]*cli\.js guard ID with --source or --text/)
  const before = lock()
  assert.match(run(2, 'guard', 'pro', '--text', 'Pro for {value}').error, /No matching text/)
  assert.equal(lock(), before)
  const rewritten = run(0, 'guard', 'pro', '--text', 'Pro plan: {value} for each\n  seat')
  assert.equal(rewritten.rule.text, 'Pro plan: {value} for each seat')
  assert.deepEqual([rewritten.status, rewritten.value], ['changed', '$25'])
  assert.deepEqual(rewritten.history, fact.history)
  assert.deepEqual(Object.keys(JSON.parse(lock()).facts[0]), Object.keys(fact))
  run(0, 'update', '--accept', run(1, 'diff').review)
  assert.deepEqual(
    run(0, 'history').facts[0].history.map((x) => x.value),
    ['$20', '$25'],
  )
})

test('a moved source keeps its conditions, and a fact keeps its kind', (t) => {
  const { run, write, lock } = workspace(t)
  const plan = (name, currency) => write(name, JSON.stringify({ pro: { price: 20, currency } }))
  plan('a.json', 'USD')
  write('a.txt', 'Free limit: 3 GB')
  const track = (id, source, ...rule) =>
    run(0, 'track', id, '--id', id, '--source', source, ...rule)
  track('price', 'a.json', '--pointer', '/pro/price')
  track('limit', 'a.txt', '--line', 'Free limit: {value} GB')
  run(0, 'track', 'Later?', '--id', 'later')
  const before = lock()
  const fail = (error, ...args) => assert.match(run(2, 'guard', ...args).error, error)
  plan('b.json', 'EUR')
  fail(/currency.*USD.*EUR/, 'price', '--source', 'b.json')
  fail(/--text needs a fact read from text/, 'price', '--text', 'price {value}')
  fail(/--pointer needs a fact read from JSON/, 'limit', '--pointer', '/limit')
  fail(/pending/, 'later', '--source', 'a.txt')
  fail(/--source PATH_OR_URL/, 'price')
  assert.equal(lock(), before)
  plan('b.json', 'USD')
  assert.equal(run(0, 'guard', 'price', '--source', 'b.json').rule.source, 'b.json')
  const text = run(0, 'guard', 'limit', '--text', 'limit: {value} GB')
  assert.deepEqual(text.rule, { source: 'a.txt', text: 'limit: {value} GB' })
  run(0, 'check', 'limit')
})

test('a piece of text needs one {value} with words before it', (t) => {
  const { run, write, file } = workspace(t)
  write('page.html', '<p>Pro $20 per seat')
  const fail = (error, question, ...args) =>
    assert.match(run(2, 'track', question, '--source', 'page.html', ...args).error, error)
  for (const text of [
    ...['{value} per seat', '| {value}', 'Pro $20', 'Pro {value} per {value}'],
    ...['Pro {lines}', '{lines} seat', 'Pro {lines} seat {value}'],
  ])
    fail(/one \{value\} and the words before it/, 'Price?', '--text', text)
  fail(/Choose one of/, 'Price?', '--text', 'Pro {value}', '--line', 'Pro {value}')
  fail(/--expect requires --pointer/, 'Price?', '--text', 'Pro {value}', '--expect', '/a=b')
  fail(
    /Unverified currency USD.*words that name it to --text/,
    'Price in USD?',
    ...['--text', 'Pro {value} per seat'],
  )
  assert.equal(existsSync(file('facts.lock')), false)
  // Some pages have no space between two words.
  write('page.html', '<span>Price in</span><span>USD</span><p>Pro $20 per seat')
  run(0, 'track', 'Price in USD?', '--source', 'page.html', '--text', 'Price inUSD Pro {value} per')
})

test('a command that the tool prints can be copied and run', (t) => {
  const { write, file, cwd } = workspace(t)
  for (const name of ['src', 'package.json'])
    cpSync(new URL('../' + name, import.meta.url), file('my skills/facts/' + name), {
      recursive: true,
    })
  const shell = (command) => execSync(command, { cwd, encoding: 'utf8' })
  const tool = 'node "my skills/facts/src/cli.js"'
  const change = (number) => write('a.json', JSON.stringify({ list: [{ id: 'a', number }] }))
  const diff = (command) =>
    spawnSync(command + ' diff', { cwd, encoding: 'utf8', shell: true }).stdout
  const printed = (text, pattern) => pattern.exec(text)[0]
  change(1)
  shell(`${tool} track Size? --id size --source a.json --pointer list/0/number`)
  const byPlace = /node "my skills\/facts\/src\/cli\.js" guard size --pointer '[^']+'/
  change(2)
  const update = printed(diff(tool), /node "my skills\/facts\/src\/cli\.js" update --accept \w+/)
  assert.match(shell(update), /^accepted/)
  rmSync(file('facts.lock'))
  const track = `${tool} track Size? --id size --source a.json --pointer list/0/number`
  const guard = printed(shell(track), byPlace)
  // The Windows shell doesn't know this kind of quotes.
  if (process.platform === 'win32') return
  assert.match(shell(guard), /still has this value/)
  mkdirSync(file('node_modules/.bin'), { recursive: true })
  symlinkSync(file('my skills/facts/src/cli.js'), file('node_modules/.bin/facts'))
  change(3)
  assert.match(diff('node_modules/.bin/facts'), /run: npx --no-install facts update --accept/)
})

test('a line that starts with the dash of a Markdown list is no option', (t) => {
  const { run, write } = workspace(t)
  write('list.md', '- Node.js: 22 or 24\n')
  const track = (...rule) => run(0, 'track', 'Node' + rule, '--source', 'list.md', ...rule)
  assert.equal(track('--line', '- Node.js: {value}').history[0].value, '22 or 24')
  assert.equal(track('--text', '- Node.js: {value} or').history[0].value, '22')
})

test('a change in a list shows which lines are new, gone or different', (t) => {
  const { run, write, lock, cwd } = workspace(t)
  const entry = (i) => `Plan ${i} costs ${i}0 USD a month`
  const list = Array.from({ length: 12 }, (_, i) => entry(i))
  const page = (lines) => write('page.txt', ['Plans', ...lines, 'Questions?'].join('\n'))
  const show = (...args) =>
    spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' }).stdout
  const rows = () => show('diff').split('\n').slice(2, -3)
  const kept = (...numbers) => numbers.map((i) => '  ' + JSON.stringify(entry(i)))
  page(list)
  run(
    0,
    'track',
    'What do the plans cost in USD?',
    '--source',
    'page.txt',
    '--text',
    'Plans {lines} Questions',
  )
  assert.deepEqual(JSON.parse(lock()).facts[0].history[0].value, list)
  assert.ok(show('list').includes('\n    "Plan 0 costs 00 USD a month"\n    "Plan 1 '))
  page(list.with(5, 'Plan 5 costs 55 USD a month'))
  assert.deepEqual(rows(), [
    ...['  …', ...kept(2, 3, 4)],
    ...['- "Plan 5 costs 50 USD a month"', '+ "Plan 5 costs 55 USD a month"'],
    ...[...kept(6, 7, 8), '  …'],
  ])
  const changed = [...list.slice(1), 'Plan X is free', 'Plan Y is free']
  page(changed)
  assert.deepEqual(rows(), [
    ...['- "Plan 0 costs 00 USD a month"', ...kept(1, 2, 3), '  …', ...kept(9, 10, 11)],
    ...['+ "Plan X is free"', '+ "Plan Y is free"'],
  ])
  const { results, review } = run(1, 'check')
  assert.deepEqual(results[0].value, changed)
  run(0, 'update', '--accept', review)
  // Other line breaks and spaces are no change.
  page([changed.join('  ')])
  run(0, 'check')
})

test('a change in a long paragraph shows the part that changed', (t) => {
  const { run, write, cwd } = workspace(t)
  const words = (price) =>
    `Plans\n${'many words '.repeat(20)}for $${price} a month${' and more words'.repeat(20)}\nEnd`
  write('page.txt', words(90))
  run(0, 'track', 'Plans?', '--source', 'page.txt', '--text', 'Plans {lines} End')
  write('page.txt', words(95))
  const { stdout } = spawnSync(process.execPath, [cli, 'diff'], { cwd, encoding: 'utf8' })
  assert.match(stdout, /\n- "…[^"]{30,70}for \$90 a month[^"]{20,70}…"\n/)
  assert.match(stdout, /\n\+ "…[^"]{30,70}for \$95 a month[^"]{20,70}…"\n/)
})

test('a value can become a list and keeps its history', (t) => {
  const { run, write, lock, file } = workspace(t)
  write('page.txt', 'Runs on Ubuntu 24.04\nQuestions?')
  const track = ['track', 'Systems in EUR?', '--id', 'systems', '--source', 'page.txt']
  assert.match(run(2, ...track, '--text', 'Runs on {lines} Questions').error, /currency EUR/)
  track[1] = 'Systems?'
  run(0, ...track, '--text', 'Runs on {value}')
  const guard = (code) => run(code, 'guard', 'systems', '--text', 'Runs on {lines} Questions')
  assert.equal(guard(0).status, 'unchanged')
  write('page.txt', 'Runs on Ubuntu 24.04\nUbuntu 26.04\nQuestions?')
  const { review } = run(1, 'check')
  run(0, 'update', '--accept', review)
  const { history } = run(0, 'history').facts[0]
  const answers = ['Ubuntu 24.04', ['Ubuntu 24.04', 'Ubuntu 26.04']]
  assert.deepEqual(
    history.map(({ value }) => value),
    answers,
  )
  const good = lock()
  for (const value of [[], [1], [['Ubuntu 24.04']], ['a\nb'], ['a'.repeat(600), 'b'.repeat(600)]]) {
    const state = JSON.parse(good)
    state.facts[0].history[1].value = value
    writeFileSync(file('facts.lock'), JSON.stringify(state))
    run(2, 'list')
  }
})

test('a long text that became a number is shown in full', (t) => {
  const { run, plan, add, cwd } = workspace(t)
  plan('a'.repeat(300))
  add()
  plan(5)
  const { stdout } = spawnSync(process.execPath, [cli, 'diff'], { cwd, encoding: 'utf8' })
  assert.match(stdout, /\n- "a{300}"\n\+ 5\n/)
  assert.equal(run(1, 'diff').results[0].value, 5)
})

test('a line keeps the marks of a document and a piece of text ignores them', (t) => {
  const { run, write } = workspace(t)
  const track = (id, ...rule) => run(0, 'track', id + '?', '--source', 'plans.md', ...rule)
  write('plans.md', '| **Pro** | $20 | USD |\n')
  const line = track('USD line', '--line', '| **Pro** | {value} | USD |')
  const text = track('USD text', '--text', 'Pro {value} USD')
  assert.deepEqual([line.history[0].value, text.history[0].value], ['$20', '$20'])
  assert.equal(run(0, 'check').results.length, 2)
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

const offers = (write, ...rows) =>
  write(
    'plans.json',
    JSON.stringify({
      offers: rows.map(([sku, amount, id]) => ({ sku, id, amount, currency: 'USD' })),
    }),
  )

test('a named list entry is followed when the list changes', (t) => {
  const { run, write } = workspace(t)
  const track = (code, question, ...args) =>
    run(code, 'track', question, '--source', 'plans.json', '--pointer', ...args)
  offers(write, ['free', 0, 1], ['pro', 20, 2])
  const fact = track(0, 'Pro price in USD?', '/offers/sku=pro/amount')
  assert.deepEqual(fact.rule.expect, { '/offers/sku=pro/currency': 'USD' })
  assert.equal(fact.position, undefined)
  track(0, 'Offer 2?', '/offers/id=2/amount', '--expect', '/offers/id=2/sku=pro')
  offers(write, ['pro', 20, 2], ['team', 45, 3], ['free', 0, 1])
  run(0, 'check')
  offers(write, ['team', 45, 3], ['pro', 25, 2])
  const changed = run(1, 'check').results
  assert.deepEqual(
    changed.map((r) => [r.value, r.position]),
    [
      [25, undefined],
      [25, undefined],
    ],
  )
  offers(write, ['team', 45, 3], ['pro', 25, 4])
  assert.match(run(2, 'check').results[1].error, /No list entry has id=2/)
  offers(write, ['pro', 25, 2], ['pro', 30, 3])
  assert.match(run(2, 'check').results[0].error, /Several list entries have sku=pro/)
  track(2, 'Unknown?', '/offers/sku=basic/amount')
  write('plans.json', '[{"name":"Pro / EU","price":20},{"name":null,"price":3}]')
  track(0, 'Slash?', '/name=Pro ~1 EU/price')
  track(2, 'Null?', '/name=null/price')
  write('plans.json', '{"a=b":{"price":20,"unit":"GB"}}')
  track(0, 'Plain key?', '/a=b/price', '--expect', '/a=b/unit=GB')
})

test('a rule by position can switch to a name and keeps its history', (t) => {
  const { run, write, lock, cwd } = workspace(t)
  const pointer = (name) => ['guard', 'pro', '--pointer', name]
  offers(write, ['pro', 20], ['team', 45])
  const track = ['track', 'Pro?', '--id', 'pro', '--source', 'plans.json']
  const fact = run(0, ...track, '--pointer', '/offers/0/amount')
  assert.equal(fact.position, '/offers/0')
  assert.equal(fact.entryPointer, '/offers/sku=pro/amount')
  assert.deepEqual(Object.keys(JSON.parse(lock()).facts[0]), ['id', 'question', 'rule', 'history'])
  offers(write, ['team', 45], ['pro', 25])
  assert.equal(run(1, 'check').results[0].position, '/offers/0')
  const text = spawnSync(process.execPath, [cli, 'diff'], { cwd, encoding: 'utf8' }).stdout
  assert.match(text, /\/offers\/0 may hold another entry now\n- 20\n\+ 45/)
  const before = lock()
  for (const bad of [
    '/offers/1/amount',
    '/offers/sku=pro/id',
    '/offers/sku=pro',
    '/sku=pro/0/amount',
  ])
    assert.match(
      run(2, ...pointer(bad)).error,
      /Only replace list positions in \/offers\/0\/amount/,
    )
  assert.match(run(2, ...pointer('/offers/sku=basic/amount')).error, /No list entry/)
  assert.equal(lock(), before)
  const named = run(0, ...pointer('/offers/sku=pro/amount'), '--expect', '/offers/sku=pro/sku=pro')
  assert.deepEqual(named.rule.expect, {
    '/offers/sku=pro/currency': 'USD',
    '/offers/sku=pro/sku': 'pro',
  })
  assert.deepEqual(named.history, fact.history)
  const { review, results } = run(1, 'diff')
  assert.equal(results[0].position, undefined)
  run(0, 'update', '--accept', review)
  assert.deepEqual(
    run(0, 'history').facts[0].history.map((x) => x.value),
    [20, 25],
  )
})

test('only names that identify an entry are offered', (t) => {
  const { run, write } = workspace(t)
  let count = 0
  const offered = (entries, pointer = '/0/n') => {
    write('list.json', JSON.stringify(entries))
    const question = 'Question ' + ++count
    const fact = run(0, 'track', question, '--source', 'list.json', '--pointer', pointer)
    return [fact.position, fact.entryPointer]
  }
  const at = (path) => ['/0', path]
  assert.deepEqual(
    offered([
      { ID: 7, name: 'x', n: 1 },
      { ID: 8, name: 'x', n: 1 },
    ]),
    at('/ID=7/n'),
  )
  assert.deepEqual(
    offered([
      { id: 7, name: 'a/b', n: 1 },
      { id: 7, name: 'c', n: 1 },
    ]),
    at('/name=a~1b/n'),
  )
  assert.deepEqual(
    offered(
      [
        { id: 1, name: 'x' },
        { id: 1, name: 'y' },
      ],
      '/0/name',
    ),
    at(undefined),
  )
  for (const name of [
    '',
    null,
    { a: 1 },
    'two\nlines',
    'x'.repeat(600),
    "a'b",
    '$(id)',
    'a`b',
    'a;b',
  ])
    assert.deepEqual(
      offered([
        { name, n: 1 },
        { name: 'other', n: 2 },
      ]),
      at(undefined),
    )
  assert.deepEqual(offered({ 0: { name: 'x', n: 1 } }), [undefined, undefined])
  assert.deepEqual(
    offered([
      { cycle: '22', n: 1 },
      { cycle: '24', n: 2 },
    ]),
    at('/cycle=22/n'),
  )
  assert.deepEqual(offered([{ cycle: '22', n: 1 }]), at(undefined))
  assert.deepEqual(
    offered([
      { seats: 5, n: 1 },
      { seats: 6, n: 2 },
    ]),
    at(undefined),
  )
  assert.deepEqual(offered([{ tiers: [{ name: 'a', n: 1 }], id: 'x' }], '/0/tiers/0/n'), [
    '/0/tiers/0',
    '/id=x/tiers/name=a/n',
  ])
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

test('a list entry named by its currency is currency evidence', (t) => {
  const { run, write } = workspace(t)
  write('rates.json', '{"rates":[{"currency":"EUR","rate":1},{"currency":"USD","rate":1.02}]}')
  const track = (code, question) =>
    run(code, 'track', question, '--source', 'rates.json', '--pointer', '/rates/currency=USD/rate')
  track(0, 'Exchange rate for USD?')
  assert.match(track(2, 'Exchange rate for EUR?').error, /Unverified currency EUR/)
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
  assert.match(result.error, /cli\.js diff limit --offline/)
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

test('without a command, the tool shows its help', () => {
  const { stdout } = spawnSync(process.execPath, [cli], { encoding: 'utf8', timeout: 10000 })
  assert.match(stdout, /facts track "Question\?"/)
})

test('--version matches package.json', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const result = spawnSync(process.execPath, ['src/cli.js', '--version'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), version)
})
