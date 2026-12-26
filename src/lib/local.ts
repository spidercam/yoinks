import {statSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import os from 'node:os'
import path from 'node:path'

// Terminal drops may arrive as plain paths, shell-escaped text or file URLs.
// Never evaluate the pasted text in a shell.
export function localFile(input: string) {
  const text = input.trim()
  if (!text) return
  try {
    const unquoted = text.replace(/^(['"])(.*)\1$/, '$2')
    const decoded = unquoted.startsWith('file://') ? fileURLToPath(unquoted)
      : unquoted.replace(/^~\//, os.homedir() + '/').replace(/\\(.)/g, '$1')
    for (const candidate of [input, text, unquoted, decoded]) {
      if (statSync(candidate, {throwIfNoEntry: false})?.isFile()) return path.resolve(candidate)
    }
  } catch {
    return
  }
}
