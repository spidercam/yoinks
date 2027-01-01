import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HISTORY_FILE = path.join(os.homedir(), '.config', 'yoinks', 'history.json')
const LIMIT = 50

export function loadHistory(): string[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'))
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

/** Prepend a url (deduped, capped) and persist. Returns the new list. */
export function addToHistory(url: string): string[] {
  const next = [url, ...loadHistory().filter(entry => entry !== url)].slice(0, LIMIT)
  try {
    const dir = path.dirname(HISTORY_FILE)
    fs.mkdirSync(dir, {recursive: true, mode: 0o700})
    fs.chmodSync(dir, 0o700)
    fs.writeFileSync(HISTORY_FILE, `${JSON.stringify(next, null, 2)}\n`, {mode: 0o600})
    fs.chmodSync(HISTORY_FILE, 0o600)
  } catch {
    // history is a nicety — never let it break a download
  }
  return next
}
