// The text that a visitor sees on a web page, with a line for each paragraph, heading and table row.
const named = new Map(
  Object.entries({
    ...{ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ' },
    ...{ thinsp: ' ', shy: '', zwnj: '', zwj: '', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“' },
    ...{ rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', prime: '′', Prime: '″', ndash: '–' },
    ...{ mdash: '—', minus: '−', hyphen: '‐', hellip: '…', middot: '·', bull: '•', sect: '§' },
    ...{
      para: '¶',
      dagger: '†',
      Dagger: '‡',
      deg: '°',
      copy: '©',
      reg: '®',
      trade: '™',
      cent: '¢',
    },
    ...{ pound: '£', yen: '¥', euro: '€', curren: '¤', dollar: '$', percnt: '%', num: '#' },
    ...{ ast: '*', plus: '+', equals: '=', period: '.', comma: ',', colon: ':', semi: ';' },
    ...{ sol: '/', lpar: '(', rpar: ')', lsqb: '[', rsqb: ']', lowbar: '_', commat: '@' },
    ...{ excl: '!', quest: '?', plusmn: '±', times: '×', divide: '÷', ne: '≠', le: '≤', ge: '≥' },
    ...{ asymp: '≈', infin: '∞', micro: 'µ', permil: '‰', ordm: 'º', ordf: 'ª', frac14: '¼' },
    ...{ frac12: '½', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', larr: '←', uarr: '↑' },
    ...{ rarr: '→', darr: '↓', harr: '↔', check: '✓', iexcl: '¡', iquest: '¿', szlig: 'ß' },
    ...{ aelig: 'æ', AElig: 'Æ', oelig: 'œ', OElig: 'Œ', oslash: 'ø', Oslash: 'Ø', lstrok: 'ł' },
    ...{ Lstrok: 'Ł', dstrok: 'đ', Dstrok: 'Đ', inodot: 'ı', imath: 'ı', eth: 'ð', ETH: 'Ð' },
    ...{ thorn: 'þ', THORN: 'Þ', lsaquo: '‹', rsaquo: '›', equiv: '≡', lrm: '', rlm: '' },
  }),
)
// &eacute; is an e with an acute accent, and so on for every other letter.
const accents = new Map(
  Object.entries({
    ...{ acute: '\u0301', grave: '\u0300', circ: '\u0302', uml: '\u0308', tilde: '\u0303' },
    ...{ ring: '\u030a', cedil: '\u0327', caron: '\u030c', ogon: '\u0328', breve: '\u0306' },
    ...{ dblac: '\u030b', macr: '\u0304', dot: '\u0307' },
  }),
)
const windows = new TextDecoder('windows-1252')

const decode = (text) =>
  text.replace(
    /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}\d{0,2}));?/gi,
    (all, dec, hex, name) => {
      if (name) {
        const accent = accents.get(name.slice(1))
        return named.get(name) ?? (accent ? (name[0] + accent).normalize('NFC') : all)
      }
      const code = dec ? Number(dec) : parseInt(hex, 16)
      // From 128 to 159 these are the characters of Windows-1252, as in &#146; for an apostrophe.
      if (code > 127 && code < 160) return windows.decode(new Uint8Array([code]))
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    },
  )

// One space between words, two between table cells and no empty lines.
// Characters that nobody sees can sit in the middle of a word.
export const tidy = (text) =>
  text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/(?![\t\n])[\p{Cc}\p{Cf}]/gu, '')
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, (space) => (space.includes('\t') ? '  ' : ' ')))
    .filter(Boolean)
    .join('\n')

const list = (names) => new Set(names.split(' '))
const empty = list('area base br col embed hr img input link meta source track wbr')
const inline = list(
  'a abbr b bdi bdo cite code data del em font i img ins kbd label mark picture q s small source ' +
    'span strong sub sup time tt u var wbr',
)
const raw = list('iframe noembed noframes script style textarea title')
const unseen = list('noscript svg template')

// Reads the attributes of a tag and finds its end. A value in quotation marks can contain a >.
function readTag(html, at) {
  const attribute = /[\s/]*([^\s=>/][^\s=>/]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y
  const attrs = {}
  attribute.lastIndex = at
  for (let found; (found = attribute.exec(html));) {
    at = attribute.lastIndex
    attrs[found[1].toLowerCase()] ??= found[2] ?? found[3] ?? found[4] ?? ''
  }
  const end = html.indexOf('>', at)
  return { attrs, end: end < 0 ? html.length : end + 1 }
}

// A table row is one line, unless a cell has several. Some sites put each cell's text in a paragraph.
const edgeOfRow = '\x1e'
function row(_all, text) {
  const cells = text.split('\t').map((cell) => cell.trim())
  return '\n' + (cells.some((cell) => cell.includes('\n')) ? text : cells.join('\t')) + '\n'
}

export function pageText(html) {
  const pieces = []
  let hidden
  let pre = 0
  let at = 0
  while (at < html.length) {
    const next = html.indexOf('<', at)
    const text = html.slice(at, next < 0 ? html.length : next)
    pieces.push(decode(pre ? text : text.replace(/\s+/g, ' ')))
    if (next < 0) break
    if (html.startsWith('<!--', next)) {
      const end = html.indexOf('-->', next + 4)
      at = end < 0 ? html.length : end + 3
      continue
    }
    const start = /<(\/?)([a-z][^\s/>]*)/iy
    start.lastIndex = next
    const found = start.exec(html)
    if (!found) {
      const isMark = /[!?/]/.test(html[next + 1] ?? '')
      if (!isMark) pieces.push('<')
      at = isMark ? html.indexOf('>', next) + 1 || html.length : next + 1
      continue
    }
    const isEnd = found[1] === '/'
    const tag = found[2].toLowerCase()
    const { attrs, end } = readTag(html, start.lastIndex)
    at = end
    if (tag === 'pre') pre = Math.max(0, pre + (isEnd ? -1 : 1))
    if (!isEnd && raw.has(tag)) {
      const close = new RegExp('</' + tag + '(?=[\\s/>])', 'gi')
      close.lastIndex = at
      at = close.exec(html)?.index ?? html.length
    }
    // Hidden text is taken out at the end of its element. Without an end it stays.
    if (hidden?.tag === tag) {
      hidden.depth += isEnd ? -1 : 1
      if (!hidden.depth) {
        pieces.length = hidden.from
        hidden = undefined
      }
    } else if (
      !hidden &&
      !isEnd &&
      !empty.has(tag) &&
      !(tag === 'svg' && html[end - 2] === '/') &&
      (unseen.has(tag) ||
        (attrs.hidden !== undefined && attrs.hidden !== 'until-found') ||
        /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrs.style ?? ''))
    ) {
      hidden = { tag, depth: 1, from: pieces.length }
    }
    if (tag === 'td' || tag === 'th') pieces.push('\t')
    else if (tag === 'tr' || tag === 'table') pieces.push(edgeOfRow)
    else if (!inline.has(tag)) pieces.push('\n')
  }
  return tidy(pieces.join('').replace(/\x1e([^\x1e]*)/g, row))
}

// The address in [text](address "title") can contain pairs of parentheses.
const address = /\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*(?:\s"[^"]*")?\)/.source
const image = new RegExp('!\\[[^[\\]]*\\]' + address, 'g')
const link = new RegExp('\\[([^[\\]]*)\\](?:' + address + '|\\[[^\\]]*\\])', 'g')

// Code keeps all its characters, as in __init__. Until the other marks are gone, a number between
// two characters that no source contains takes its place.
function plainLine(line) {
  const code = []
  const words = line
    .replace(/^[>\s]+/, '')
    .replace(/^(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ x]\]\s)?/i, '')
    .replace(/(^|\|\s*)(?:#{1,6}|[-*+])\s+(?=[^\s|])/g, '$1')
    .replace(image, '')
    .replace(/`([^`]+)`/g, (_all, text) => '\0' + (code.push(text) - 1) + '\0')
    .replace(link, '$1')
    .replace(/<\/?(?:a|b|br|code|div|em|i|img|p|span|strong|sub|sup|u)(?:\s[^<>]*)?\/?>/gi, ' ')
    .replace(/(?<![\\\s])\*+|(?<!\\)\*+(?=\S)|`+/g, '')
    .replace(/(?<![\\\p{L}\p{N}])_+(?=\S)|(?<=[^\s\\])_+(?![\p{L}\p{N}])/gu, '')
  const cells = /^\||\s\|\s/.test(words) ? words.replace(/(?<!\\)\|/g, '\t') : words
  return decode(cells)
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/\0(\d+)\0/g, (_all, i) => code[i])
}

// Markdown without its marks, so that the words are those of the page that it describes.
// Some sites send Markdown to a tool and a web page to a browser.
export function markdownText(text) {
  const lines = []
  let fence = ''
  for (const line of tidy(text).split('\n')) {
    const [, mark, rest] = /^(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line) ?? []
    if (fence ? mark?.startsWith(fence) && !rest : mark) fence = fence ? '' : mark
    else if (fence) lines.push(line)
    else if (!/^(?:[|\s:-]*-{3}[|\s:-]*|={3,})$/.test(line)) lines.push(plainLine(line))
  }
  return tidy(lines.join('\n'))
}
