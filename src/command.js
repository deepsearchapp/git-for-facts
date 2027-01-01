import { basename, isAbsolute, relative, sep } from 'node:path'

// Installed as a skill, the tool has no command of its own. People copy the commands that it prints,
// also from the log of a scheduled check, so they name the tool the way it was called.
function called(file) {
  if (basename(file) === 'cli.js') {
    const near = relative('.', file)
    const path = (near.startsWith('..') || isAbsolute(near) ? file : near).replaceAll(sep, '/')
    return 'node ' + (/^[\w@%+=:,./-]+$/.test(path) ? path : '"' + path + '"')
  }
  return /[\\/]node_modules[\\/]\.bin[\\/]/.test(file) ? 'npx --no-install facts' : 'facts'
}

export const facts = called(process.argv[1] ?? '')
