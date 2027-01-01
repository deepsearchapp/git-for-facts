import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList } from 'node:net'
import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { resolve, sep } from 'node:path'

const limit = 2 * 1024 * 1024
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

export function sourceName(input) {
  clean(input, 'Source', 2048)
  if (input.startsWith('https://')) {
    const url = new URL(input)
    if (
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      url.search ||
      /[?#\\]|^https:\/\/[^/]*@/.test(input) ||
      !/^[a-z0-9.-]+$/.test(url.hostname) ||
      !url.hostname.includes('.') ||
      /^[0-9.]+$/.test(url.hostname) ||
      /\.(local|localhost|internal)\.?$/.test(url.hostname)
    ) {
      throw Error('Use a public HTTPS hostname without credentials, query, fragment or custom port')
    }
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

async function remote(url) {
  const signal = AbortSignal.timeout(12000)
  const ip = await Promise.race([
    publicAddress(url.hostname),
    new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(Error('DNS timeout')), { once: true }),
    ),
  ])
  return new Promise((ok, fail) => {
    const req = request(
      url,
      {
        agent: false,
        family: 4,
        signal,
        lookup: (_name, _opts, callback) => callback(null, ip, 4),
        headers: {
          'User-Agent': 'Git-for-Facts/1.1',
          Accept: 'application/json, text/plain, text/markdown',
        },
      },
      (response) => {
        const type = response.headers['content-type'] || ''
        const abort = (reason) => {
          fail(Error(reason))
          response.destroy()
        }
        if (response.statusCode !== 200)
          return abort('HTTP ' + response.statusCode + ' (expected 200)')
        if (
          !/^(application\/(?:[\w.+-]+\+)?json|text\/(?:plain|markdown|csv))(?:;|$)/i.test(type)
        ) {
          return abort('Expected JSON or plain text. Use an API or raw document URL')
        }
        let size = 0
        const chunks = []
        response.on('error', fail)
        response.on('aborted', () => fail(Error('Incomplete response')))
        response.on('data', (chunk) => {
          size += chunk.length
          if (size > limit) return abort('Source exceeds 2 MiB')
          chunks.push(chunk)
        })
        response.on('end', () =>
          response.complete ? ok(Buffer.concat(chunks)) : fail(Error('Incomplete response')),
        )
      },
    )
    req.on('error', fail)
    req.end()
  })
}

async function local(name) {
  const root = await realpath('.')
  const file = resolve(root, name)
  if (!file.startsWith(root + sep) || (await realpath(file)) !== file) {
    throw Error('Local sources must be regular files inside the project without symlinks')
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > limit) throw Error('Expected a regular file up to 2 MiB')
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

export async function readSource(name, offline) {
  const source = sourceName(name)
  const web = source.startsWith('https://')
  if (web && offline) throw Error('Remote source disabled by --offline')
  const bytes = web ? await remote(new URL(source)) : await local(source)
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(bytes)
}
