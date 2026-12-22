import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const dir = mkdtempSync(join(tmpdir(), 'facts-demo-'))
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
function run(args, code = 0) {
  const result = spawnSync(process.execPath, [cli, ...args, '--offline'], {
    cwd: dir,
    encoding: 'utf8',
  })
  if (result.status !== code) throw result.error ?? Error(result.stderr || result.stdout)
  return result.stdout.trim()
}

try {
  const publish = (price) =>
    writeFileSync(join(dir, 'pricing.md'), 'Pro costs $' + price + ' per seat per month.\n')
  console.log('A fictional pricing page · offline demo\n')
  publish(20)
  console.log(
    run([
      'track',
      'What does Pro cost per seat each month?',
      '--id',
      'pro',
      '--source',
      'pricing.md',
      '--line',
      'Pro costs {value} per seat per month.',
    ]),
  )
  publish(25)
  console.log('\n$ facts diff')
  console.log(run(['diff'], 1))
  const { review } = JSON.parse(run(['diff', '--json'], 1))
  console.log('\n$ facts update --accept ' + review)
  console.log(run(['update', '--accept', review]))
  console.log('\n$ facts history pro')
  console.log(run(['history', 'pro']))
  console.log('\n$ facts check')
  console.log(run(['check']))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
