import {statSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.webm',
  '.avi',
  '.m4v',
  '.flv',
  '.wmv',
  '.ts',
  '.mts',
  '.m2ts',
  '.mpg',
  '.mpeg',
  '.3gp',
  '.ogv',
  '.gif',
  '.vob',
])

export function isMediaFile(filepath: string): boolean {
  return MEDIA_EXTENSIONS.has(path.extname(filepath).toLowerCase())
}

// Terminal drops may arrive as plain paths, shell-escaped text or file URLs.
// Never evaluate the pasted text in a shell.
export function localFile(input: string, opts?: {anyFile?: boolean}): string | undefined {
  const text = input.trim()
  if (!text) return
  try {
    const unquoted = text.replace(/^(['"])(.*)\1$/, '$2')
    const decoded = unquoted.startsWith('file://')
      ? fileURLToPath(unquoted)
      : unquoted.replace(/^~\//, `${os.homedir()}/`).replace(/\\(.)/g, '$1')
    for (const candidate of [input, text, unquoted, decoded]) {
      if (statSync(candidate, {throwIfNoEntry: false})?.isFile()) {
        const resolved = path.resolve(candidate)
        if (opts?.anyFile || isMediaFile(resolved)) return resolved
      }
    }
  } catch {
    return
  }
}
