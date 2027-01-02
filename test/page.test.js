import test from 'node:test'
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { once } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { extract, search } from '../src/facts.js'
import { markdownText, pageText } from '../src/page.js'
import { readSource } from '../src/source.js'

const pick = (data, text) => extract(data, { text })

test('a web page becomes the text that a visitor sees', () => {
  const html = `<!doctype html><head><title>Shop</title><style>p { margin: 0 }</style>
    <script>const a = '<p>$1</p>'</script></head><body><!-- $2 --><h1>Plans &amp; pri&shy;ces</h1>
    <p title="a > b">Pro <b>costs</b>
      <span>$</span>20&nbsp;USD</p><div hidden>$3</div>
    <div style="color: red; display: none"><div>$4</div>$5</div>
    <noscript>$6</noscript><svg><text>$7</text></svg><template>$8</template>
    <table><tr><th>Plan<td>Price<tr><th>Team<td>&euro;45</table>Caf&eacute; &#8364;9 &#x20ac;8 &#146;`
  assert.equal(
    pageText(html),
    'Plans & prices\nPro costs $20 USD\nPlan  Price\nTeam  €45\nCafé €9 €8 ’',
  )
})

test('a table row is one line, also if each cell holds a paragraph', () => {
  const html = `<table><tr><th><p>Version</p><th><p>Status</p></tr>
    <tr><td><p>3.15</p></td>
      <td><div>bugfix</div></td></tr>
    <tr><td>3.14<td>security<ul><li>until 2030</ul></table><p>Older versions</p>`
  const lines = [
    'Version  Status',
    '3.15  bugfix',
    '3.14  security',
    'until 2030',
    'Older versions',
  ]
  assert.equal(pageText(html), lines.join('\n'))
})

test('Markdown loses its marks', () => {
  const text = [
    ...[
      '# Prices',
      '',
      '| Plan | Price |',
      '| --- | ---: |',
      '| **Pro** | [$20](/pro "Pro") |',
      '',
    ],
    ...['- [x] `5 GB` of _storage_ in my_file_name', '> Billed \\$240 a year ![Plan](a_(1).png)'],
    ...['```sh', 'npm i', '```'],
  ].join('\n')
  assert.equal(
    markdownText(text),
    'Prices\nPlan  Price\nPro  $20\n5 GB of storage in my_file_name\nBilled $240 a year\nnpm i',
  )
})

test('words around a value match however the source writes them', () => {
  const data =
    'Pro¶\nFor growing teams\n$20\nper seat / month\nIt’s **billed** yearly\nStorage – 5 GB'
  for (const [text, value] of [
    ['Pro For growing teams {value} per seat', '$20'],
    ['PRO for growing   teams $ {value} per', '20'],
    ["It's {value} yearly", 'billed'],
    ['Storage {value}', '5 GB'],
    ['Storage - {value} GB', '5'],
  ]) {
    assert.equal(pick(data, text), value, text)
  }
  assert.equal(pick('Low: -5 °C', 'Low: {value}'), '-5 °C')
})

test('a value belongs to the nearest words and has to be the only one', () => {
  const data =
    'Pro plan features. Pro plan $20 per month.\nTeam plan $45 per month.\nAgain: Team plan $45 per month'
  assert.equal(pick(data, 'Pro plan {value} per month'), '$20')
  assert.equal(pick(data, 'Team plan {value} per month'), '$45')
  assert.throws(() => pick(data, 'plan {value} per month'), /several values: "\$20", "\$45"/)
  // Pro is also the beginning of Product. But some pages have no space between their words.
  const similar = 'Products for $9 a month\nPro $20 a month or 5 GBP for 3 GB'
  assert.equal(pick(similar, 'Pro {value} a month'), '$20')
  assert.equal(pick(similar, 'for {value} GB'), '3')
  assert.equal(pick('PlansPro$20a monthTeam', 'Pro {value} a month'), '$20')
  // The words after the value can hold the ones before it.
  const repeated = 'The platform fee is fixed.\nPlatform fee\n$20 a month as Pro platform fee'
  assert.equal(pick(repeated, 'Platform fee {value} as Pro platform fee'), '$20 a month')
  // A value ends with its line, so it can't swallow the next plan.
  assert.throws(() => pick('Pro\nask us\nTeam\n$45 per month', 'Pro {value} per month'), /No match/)
})

test('a failed match says what the source has there', () => {
  const fail = (text, error) =>
    assert.throws(() => pick('Pro plan\ncosts $20 a month', text), error)
  fail('Pro plan at {value} a month', /After "Pro plan" the source has "costs \$20 a month"/)
  fail('Pro plan costs {value} a year', /After "Pro plan costs" the source has "\$20 a month"/)
  fail('Basic {value} a month', { message: 'No matching text' })
})

test('a rewritten place is shown although only some of its words are left', () => {
  const data =
    'About memory\nMemory and more\nLimits\nFunction memory\n128 MB to 10 GB in 1-MB steps'
  const fail = (text, error) => assert.throws(() => pick(data, text), error)
  fail('You can set the memory from 128 MB to {value} here', /has "Function memory 128 MB to 10 GB/)
  // Words from after the value say nothing about what it is.
  fail('Storage {value} in 1-MB steps', { message: 'No matching text' })
})

test('{lines} takes a whole list, line by line', () => {
  const list =
    'Requirements¶\nNode.js 22 or 24\nmacOS 14, Windows 11\nWhat is next\nRequirements vary'
  assert.deepEqual(pick(list, 'Requirements {lines} What is next'), [
    'Node.js 22 or 24',
    'macOS 14, Windows 11',
  ])
  assert.deepEqual(pick(list.replaceAll('\n', ' '), 'Node.js {lines} macOS'), ['22 or 24'])
  assert.throws(
    () => pick(list, 'Requirements {value} What is next'),
    /"Node.js 22 or 24 \/ macOS 14, Windows 11".* take all with \{lines\}/,
  )
  assert.throws(() => pick('A 1 Z A 2 Z', 'A {lines} Z'), /several values: "1", "2"/)
  assert.deepEqual(pick('A 1\n2 Z A 1  2 Z', 'A {lines} Z'), ['1  2'])
  assert.throws(() => pick(`A ${'b '.repeat(600)}Z`, 'A {lines} Z'), /1199 characters/)
})

test('a search shows each place with the lines around it', () => {
  const text = [
    ...[
      'Menu',
      'Plans',
      'Docs',
      'Free',
      '$0 per month',
      'Team',
      'For groups',
      'of any size',
      '$20',
    ],
    ...['per month', 'Since 2020', 'Save 20%', 'Offices', 'Berlin', 'Paris', 'Rome', 'Oslo'],
    ...['“Pro” – ask us', 'Imprint'],
  ].join('\n')
  assert.deepEqual(search(text, ['menu']), ['Menu\nPlans\nDocs\nFree'])
  assert.deepEqual(search(text, ['$20 PER  month']), [
    'Team\nFor groups\nof any size\n$20\nper month\nSince 2020\nSave 20%\nOffices',
  ])
  assert.deepEqual(search(text, ['"pro" - ask', 'imprint']), [
    'Paris\nRome\nOslo\n“Pro” – ask us\nImprint',
  ])
  assert.deepEqual(search(text, ['menu', 'imprint']), [
    'Menu\nPlans\nDocs\nFree',
    'Rome\nOslo\n“Pro” – ask us\nImprint',
  ])
  assert.equal(search(text, ['20'])[0].split('\n').length, 10)
  assert.throws(() => search(text, ['202']), /^Error: No text with "202"$/)
  assert.throws(() => search(text, ['0%']), /^Error: No text with "0%"/)
  assert.equal(search(text, ['offices in Berlin', 'rome']).length, 1)
  assert.throws(
    () => search(text, ['offices in Berlin', 'Madrid']),
    /No text with "offices in Berlin" or "Madrid"\. The closest place has "Offices Berlin/,
  )
  assert.throws(() => search(text, ['**']), /--find/)
})

test('sources built to be slow do not hang', () => {
  const start = performance.now()
  for (const part of ['![', '[a](', '[a](b', '**', '_', '| ', '- '])
    markdownText(part.repeat(500000))
  for (const part of ['<', '<a ', '<div hidden>', '<svg>', '&#']) pageText(part.repeat(100000))
  markdownText('>'.repeat(8 * 1024 * 1024))
  assert.throws(() => pick('a '.repeat(100000), 'a {value} b'), /No matching text/)
  assert.throws(() => pick('a\n'.repeat(4000000), 'a b c {value} b'), /No matching text/)
  assert.throws(() => pick('a z '.repeat(1000000), 'a {lines} b'), /No matching text/)
  assert.ok(performance.now() - start < 15000)
})

// A local server answers in place of https://shop.example, and no test asks the real DNS.
async function shop(t, pages) {
  delete process.env.HTTPS_PROXY
  delete process.env.https_proxy
  const asked = []
  const server = http.createServer(({ url, headers }, response) => {
    asked.push(headers)
    const [status, head, body] = pages[url]
    response.writeHead(status, head).end(body)
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const { port } = server.address()
  t.mock.method(https, 'request', ({ pathname }, { headers, signal }, done) =>
    http.request({ host: '127.0.0.1', port, path: pathname, headers, signal }, done),
  )
  t.mock.method(dns, 'lookup', async () => [{ address: '1.1.1.1', family: 4 }])
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    server.close()
  })
  return { asked, read: (path, asText) => readSource('https://shop.example' + path, false, asText) }
}

test('a web page is read in its character set, however it is packed', async (t) => {
  const page = Buffer.from('<meta charset="windows-1254"><p>Pro \x80 20 de\xf0i\xfe', 'latin1')
  const packed = (name, body) => [
    200,
    { 'content-type': 'text/html', 'content-encoding': name },
    body,
  ]
  const { asked, read } = await shop(t, {
    '/': [200, { 'content-type': 'text/html' }, page],
    '/gzip': packed('gzip', gzipSync(page)),
    '/br': packed('BR', brotliCompressSync(page)),
    '/deflate': packed('deflate', deflateSync(page)),
    '/guide': [
      200,
      { 'content-type': 'text/markdown' },
      'Use `<meta charset="windows-1254">` for ğ',
    ],
    '/old': [200, { 'content-type': 'text/html' }, Buffer.from('<p>Caf\xe9 \x80 20', 'latin1')],
  })
  for (const path of ['/', '/gzip', '/br', '/deflate']) {
    assert.equal(await read(path, true), 'Pro € 20 değiş', path)
  }
  // A document can be about a page in another character set. Old pages often name none.
  assert.equal(await read('/guide', true), 'Use <meta charset="windows-1254"> for ğ')
  assert.equal(await read('/old', true), 'Café € 20')
  // Some sites send Markdown with other words than the page shows to whoever names it.
  assert.ok(asked.every(({ accept }) => /^text\/html,/.test(accept) && !/markdown/.test(accept)))
  assert.ok(asked.every((headers) => headers['accept-encoding'] === 'identity'))
})

test('a source that cannot be read says why', async (t) => {
  const html = { 'content-type': 'text/html; charset=utf-8' }
  const json = { 'content-type': 'application/json' }
  const { read } = await shop(t, {
    '/moved': [301, { ...html, location: '/new' }],
    '/gone': [404, html],
    '/scripts': [200, html, '<div id="app"></div><script>start()</script>'],
    '/prices': [200, html, '<p>$20'],
    '/data': [200, json, '{"price":20}'],
    '/zstd': [200, { ...html, 'content-encoding': 'zstd' }, 'abc'],
    '/damaged': [200, { ...html, 'content-encoding': 'gzip' }, 'abc'],
    '/bomb': [
      200,
      { ...html, 'content-encoding': 'gzip' },
      gzipSync(Buffer.alloc(9 * 1024 * 1024)),
    ],
  })
  for (const [path, error] of [
    ['/moved', /^HTTP 301\. It points to https:\/\/shop\.example\/new$/],
    ['/gone', /^HTTP 404 \(expected 200\)$/],
    ['/scripts', /no text without its scripts/],
    ['/data', /Use --pointer for JSON/],
    ['/zstd', /compressed with zstd/],
    ['/damaged', /^Damaged compressed data$/],
    ['/bomb', /^Source exceeds 8 MiB$/],
  ]) {
    await assert.rejects(read(path, true), ({ message }) => error.test(message), path)
  }
  await assert.rejects(read('/prices'), /or --text for a web page/)
  assert.equal(await read('/data'), '{"price":20}')
})
