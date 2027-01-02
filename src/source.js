import { isUtf8 } from 'node:buffer'
import { lookup, Resolver } from 'node:dns/promises'
import { Agent, request } from 'node:https'
import { BlockList } from 'node:net'
import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { resolve, sep } from 'node:path'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
import { markdownText, pageText, tidy } from './page.js'

// Web pages carry scripts and styles, which make them larger than the data they show.
const limits = { data: 2, page: 8 }
const special = new BlockList()
for (const subnet of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
]) {
  const [network, prefix] = subnet.split('/')
  special.addSubnet(network, Number(prefix))
}

export function clean(value, label, max = 512) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(value)
  ) {
    throw Error(label + ' must be one printable line of 1–' + max + ' characters')
  }
  return value
}

// The address of a source is stored in facts.lock and shown, so it must not hold a secret.
const secret =
  /^(?:key|auth|authorization|pass|passphrase|pwd|sig|app[-_]?id)$|(?:api|access|app|auth|client|licen[cs]e|private|registration|secret|subscription)[-_]?key$|(?:token|secret|password|passwd|signature|credentials?|sess(?:ion)?[-_]?id)$/i

export function sourceName(input) {
  clean(input, 'Source', 2048)
  if (input.startsWith('https://')) {
    const url = new URL(input)
    if (
      url.username ||
      url.password ||
      url.port ||
      /[#\\]|^https:\/\/[^/?]*@/.test(input) ||
      !/^[a-z0-9.-]+$/.test(url.hostname) ||
      !url.hostname.includes('.') ||
      /^[0-9.]+$/.test(url.hostname) ||
      /\.(local|localhost|internal)\.?$/.test(url.hostname)
    ) {
      throw Error('Use a public HTTPS hostname without credentials, fragment or custom port')
    }
    const name = [...url.searchParams.keys()].find((key) => secret.test(key))
    if (name !== undefined)
      throw Error(
        `The parameter ${JSON.stringify(name)} can hold a secret, which facts.lock would store. ` +
          'Use an address without it',
      )
    return url.href
  }
  const name = input.replaceAll(sep, '/').replace(/^\.\//, '')
  if (
    name.split('/').some((part) => !part || part.startsWith('.') || /[:\\]/.test(part)) ||
    name === 'facts.lock'
  ) {
    throw Error(
      'Use a public HTTPS URL or a relative source inside this directory without hidden paths',
    )
  }
  return name
}

export async function publicAddress(hostname, resolveHost = lookup) {
  // Pin the actual connection to the address we checked. Do not follow redirects.
  const records = await resolveHost(hostname, { family: 4, all: true })
  if (!records.length || records.some((r) => r.family !== 4 || special.check(r.address))) {
    throw Error('Source must resolve only to public IPv4 addresses')
  }
  return records[0].address
}

// Cloud agents and many companies reach the internet only through a proxy.
// As in curl, its address doesn't need http:// in front.
function proxyAgent({ https_proxy, HTTPS_PROXY, no_proxy, NO_PROXY }) {
  const proxy = (https_proxy || HTTPS_PROXY || '').replace(/^(?!\w+:\/\/)(?=.)/, 'http://')
  if (!/^https?:/i.test(proxy) || !URL.canParse(proxy)) return false
  if (!process.allowedNodeEnvironmentFlags.has('--use-env-proxy')) {
    console.error(
      `Node.js ${process.version} can't use HTTPS_PROXY. If requests fail, update Node.js.`,
    )
    return false
  }
  return new Agent({ proxyEnv: { https_proxy: proxy, no_proxy: no_proxy || NO_PROXY } })
}
let agent

// Few sites send compressed data although the request asks them not to.
const unpack = {
  identity: (bytes) => bytes,
  gzip: gunzipSync,
  br: brotliDecompressSync,
  deflate: inflateSync,
}

async function remote(url, asText) {
  agent ??= proxyAgent(process.env)
  const signal = AbortSignal.timeout(12000)
  const { hostname } = url
  let ip, dnsError
  if (agent) {
    // A network with a proxy may have no DNS. Then the proxy looks the name up and decides about it.
    const addresses = await new Resolver({ timeout: 1000, tries: 1 })
      .resolve4(hostname)
      .catch((error) => void (dnsError = error))
    const records = addresses?.map((address) => ({ address, family: 4 }))
    if (records) ip = await publicAddress(hostname, () => records)
  } else {
    ip = await Promise.race([
      publicAddress(hostname),
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('DNS timeout')), { once: true }),
      ),
    ])
  }
  return new Promise((ok, fail) => {
    // A proxy can refuse to connect, or answer in place of a site that it blocks.
    const refused = (status) => {
      const reason =
        status === 403 ? 'a proxy blocked the request' : 'the proxy answered HTTP ' + status
      return 'Could not reach ' + hostname + ': ' + reason
    }
    // Node.js says nothing about a timeout while the proxy is still connecting.
    signal.addEventListener('abort', () => fail(signal.reason), { once: true })
    const req = request(
      url,
      {
        agent,
        family: 4,
        signal,
        maxHeaderSize: 65536,
        lookup: (_name, _opts, callback) => callback(dnsError, ip, 4),
        headers: {
          'User-Agent': 'Git-for-Facts/1.4',
          // A request that names Markdown gets it from some sites, with other words than the page shows.
          Accept: asText
            ? 'text/html, text/plain;q=0.9, */*;q=0.8'
            : 'application/json, text/plain, text/markdown',
          // Some sites refuse a request without any of the headers in which browsers state such wishes.
          'Accept-Encoding': 'identity',
        },
      },
      (response) => {
        const type = response.headers['content-type'] || ''
        const abort = (reason) => {
          fail(Error(reason))
          response.destroy()
        }
        const fromProxy = ['x-deny-reason', 'x-proxy-error'].some(
          (name) => name in response.headers,
        )
        if (response.statusCode === 403 && fromProxy) return abort(refused(403))
        if (response.statusCode !== 200)
          return abort('HTTP ' + response.statusCode + moved(response, url))
        const expected = asText
          ? /^(?:application\/xhtml\+xml|text\/(?:html|plain|markdown|csv))(?:;|$)/i
          : /^(?:application\/(?:[\w.+-]+\+)?json|text\/(?:plain|markdown|csv))(?:;|$)/i
        if (!expected.test(type)) {
          const wanted = asText ? 'a web page or plain text' : 'JSON or plain text'
          let hint = ''
          if (asText && /json/i.test(type)) hint = '. Use --pointer for JSON'
          if (!asText && /html/i.test(type))
            hint = '. Use an API or raw document URL, or --text for a web page'
          return abort('Expected ' + wanted + ', got ' + (type.split(';')[0] || 'no type') + hint)
        }
        const packing = (response.headers['content-encoding'] || 'identity').trim().toLowerCase()
        if (!Object.hasOwn(unpack, packing))
          return abort("Can't unpack data compressed with " + packing)
        const limit = (asText ? limits.page : limits.data) * 1024 * 1024
        const tooLarge = 'Source exceeds ' + limit / 1024 / 1024 + ' MiB'
        let size = 0
        const chunks = []
        response.on('error', fail)
        response.on('aborted', () => fail(Error('Incomplete response')))
        response.on('data', (chunk) => {
          size += chunk.length
          if (size > limit) return abort(tooLarge)
          chunks.push(chunk)
        })
        response.on('end', () => {
          if (!response.complete) return fail(Error('Incomplete response'))
          try {
            ok({ bytes: unpack[packing](Buffer.concat(chunks), { maxOutputLength: limit }), type })
          } catch (error) {
            fail(
              Error(error.code === 'ERR_BUFFER_TOO_LARGE' ? tooLarge : 'Damaged compressed data'),
            )
          }
        })
      },
    )
    req.on('error', (error) => {
      const status = /^Failed to establish tunnel .* HTTP\/[\d.]+ (\d+)/.exec(error.message)?.[1]
      fail(status ? Error(refused(Number(status))) : error)
    })
    req.end()
  })
}

// Redirects are never followed, because the new address can be another page. Its name helps to decide.
function moved({ statusCode, headers: { location } }, url) {
  if (statusCode < 300 || statusCode > 399 || !URL.canParse(location ?? '', url))
    return ' (expected 200)'
  return '. It points to ' + new URL(location, url).href.slice(0, 500)
}

async function local(name, asText) {
  const root = await realpath('.')
  const file = resolve(root, name)
  if (!file.startsWith(root + sep) || (await realpath(file)) !== file) {
    throw Error('Local sources must be regular files inside the project without symlinks')
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    const limit = asText ? limits.page : limits.data
    if (!stat.isFile() || stat.size > limit * 1024 * 1024)
      throw Error('Expected a regular file up to ' + limit + ' MiB')
    return { bytes: await handle.readFile(), type: /\.x?html?$/i.test(name) ? 'text/html' : '' }
  } finally {
    await handle.close()
  }
}

// The character set is named in the header or near the beginning of a web page.
function decoder(bytes, type) {
  const isPage = /html/i.test(type)
  const tag = isPage && /<meta\s[^<>]*charset[^<>]*>/i.exec(bytes.toString('latin1', 0, 4096))?.[0]
  const named = (text) => /charset\s*=\s*["']?([\w:-]+)/i.exec(text)?.[1]
  const isUtf16 = bytes[0] === 0xff && bytes[1] === 0xfe
  const usual = isPage && !isUtf8(bytes) ? 'windows-1252' : 'utf-8'
  const name = isUtf16 ? 'utf-16le' : (named(type) ?? named(tag) ?? usual)
  try {
    return new TextDecoder(name, { fatal: !isPage })
  } catch {
    throw Error('Unknown character set ' + name)
  }
}

// With asText, a web page becomes the text that a visitor sees.
export async function readSource(name, offline, asText = false) {
  const source = sourceName(name)
  const web = source.startsWith('https://')
  if (web && offline) throw Error('Remote source disabled by --offline')
  const { bytes, type } = web ? await remote(new URL(source), asText) : await local(source, asText)
  const data = decoder(bytes, asText ? type : '').decode(bytes)
  if (!asText) return data
  if (/html/i.test(type)) {
    const text = pageText(data)
    if (text) return text
    throw Error('The page has no text without its scripts. Look for its Markdown version or an API')
  }
  return /markdown/i.test(type) || /\.(?:md|mdx|markdown)$/i.test(source)
    ? markdownText(data)
    : tidy(data)
}
