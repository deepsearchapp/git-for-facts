import { readFile, open, rename, unlink, lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { facts } from './command.js'
import { parseDocument, validate } from './facts.js'

const file = 'facts.lock'
const guard = '.facts-write'

async function current() {
  try {
    if (!(await lstat(file)).isFile()) throw Error('facts.lock must be a regular file')
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export async function load(allowNew = false) {
  const raw = await current()
  if (raw === null) {
    if (!allowNew) throw Error(`No facts.lock here. Start with ${facts} track`)
    return { raw, lock: { version: 1, facts: [] } }
  }
  return { raw, lock: validate(parseDocument(raw)) }
}

export async function save({ raw, lock }) {
  const data = JSON.stringify(validate(lock), null, 2) + '\n'
  const tmp = '.facts-' + randomUUID() + '.tmp'
  let handle
  try {
    handle = await open(guard, 'wx')
  } catch (error) {
    if (error.code === 'EEXIST')
      throw Error('Another writer holds .facts-write. Retry after it finishes')
    throw error
  }
  try {
    if ((await current()) !== raw) throw Error('facts.lock changed during this command. Retry')
    const out = await open(tmp, 'wx', 0o600)
    try {
      await out.writeFile(data)
      await out.sync()
    } finally {
      await out.close()
    }
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => {})
    await handle.close()
    await unlink(guard)
  }
}
