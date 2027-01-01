import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
const canUseProxy = process.allowedNodeEnvironmentFlags.has('--use-env-proxy')
const withProxy = { skip: !canUseProxy && 'this version of Node.js has no proxy support' }

const at = (address) => `return ['${address}']`
const noDns = "throw Error('queryA ETIMEOUT')"

// Tracks a web source behind a proxy that refuses every site, or never answers.
async function track(t, { dns, silent, no_proxy = '' }) {
  const asked = []
  const proxy = createServer().on('connect', ({ url }, socket) => {
    asked.push(url)
    socket.on('error', () => {})
    t.after(() => socket.destroy())
    if (!silent) socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  await once(proxy.listen(0, '127.0.0.1'), 'listening')
  t.after(() => proxy.close())
  const cwd = mkdtempSync(join(tmpdir(), 'facts-proxy-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  // No test asks the real DNS, and timeouts pass ten times as fast.
  const preload = `
    import { Resolver } from 'node:dns/promises'
    Resolver.prototype.resolve4 = async () => { ${dns} }
    const { timeout } = AbortSignal
    AbortSignal.timeout = (ms) => timeout.call(AbortSignal, ms / 10)`
  const args = [
    ...['--import', 'data:text/javascript,' + encodeURIComponent(preload), cli],
    ...['track', 'Newest version?', '--pointer', '/version'],
    ...['--source', 'https://registry.example/latest'],
  ]
  const https_proxy = '127.0.0.1:' + proxy.address().port
  const env = { ...process.env, https_proxy, no_proxy, NODE_USE_ENV_PROXY: '' }
  const { code, stderr } = await new Promise((done) =>
    execFile(process.execPath, args, { cwd, env, timeout: 15000 }, (error, _stdout, stderr) =>
      done({ code: error?.code, stderr }),
    ),
  )
  return { asked, code, error: stderr.trim() }
}

test('a source is read through the proxy, and a blocked one is named', withProxy, async (t) => {
  // The name can be known to this computer or only to the proxy.
  for (const dns of [at('1.1.1.1'), noDns]) {
    assert.deepEqual(await track(t, { dns }), {
      asked: ['registry.example:443'],
      code: 2,
      error: 'facts: Could not reach registry.example: a proxy blocked the request',
    })
  }
})

test('a name with a private address stays refused behind a proxy', withProxy, async (t) => {
  assert.deepEqual(await track(t, { dns: at('10.0.0.1') }), {
    asked: [],
    code: 2,
    error: 'facts: Source must resolve only to public IPv4 addresses',
  })
})

test('a host in NO_PROXY is asked directly', withProxy, async (t) => {
  assert.deepEqual(await track(t, { dns: noDns, no_proxy: 'registry.example' }), {
    asked: [],
    code: 2,
    error: 'facts: queryA ETIMEOUT',
  })
})

test('a command ends even if the proxy never answers', withProxy, async (t) => {
  assert.deepEqual(await track(t, { dns: noDns, silent: true }), {
    asked: ['registry.example:443'],
    code: 2,
    error: 'facts: The operation was aborted due to timeout',
  })
})

test('a version of Node.js without proxy support says so', { skip: canUseProxy }, async (t) => {
  const { asked, code, error } = await track(t, { dns: noDns })
  assert.deepEqual({ asked, code }, { asked: [], code: 2 })
  assert.match(
    error,
    /^Node\.js v\S+ can't use HTTPS_PROXY\. If requests fail, update Node\.js\.\n/,
  )
})
