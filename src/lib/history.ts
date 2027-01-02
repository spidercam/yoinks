import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_HISTORY_FILE = path.join(os.homedir(), '.config', 'snag', 'history.json')
const LIMIT = 50

export type HistoryEntry = {
  url: string
  title?: string
  platform?: string
  filepath?: string
  downloadedAt?: string
}

function normalizeEntry(raw: unknown): HistoryEntry | undefined {
  if (typeof raw === 'string' && raw.trim()) return {url: raw}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj.url !== 'string' || !obj.url.trim()) return undefined
  return {
    url: obj.url,
    ...(typeof obj.title === 'string' && obj.title ? {title: obj.title} : {}),
    ...(typeof obj.platform === 'string' && obj.platform ? {platform: obj.platform} : {}),
    ...(typeof obj.filepath === 'string' && obj.filepath ? {filepath: obj.filepath} : {}),
    ...(typeof obj.downloadedAt === 'string' && obj.downloadedAt ? {downloadedAt: obj.downloadedAt} : {}),
  }
}

export function loadHistoryEntries(file = DEFAULT_HISTORY_FILE): HistoryEntry[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const entries: HistoryEntry[] = []
    for (const item of parsed) {
      const normalized = normalizeEntry(item)
      if (!normalized || seen.has(normalized.url)) continue
      seen.add(normalized.url)
      entries.push(normalized)
    }
    return entries.slice(0, LIMIT)
  } catch {
    return []
  }
}

export function loadHistory(file = DEFAULT_HISTORY_FILE): string[] {
  return loadHistoryEntries(file).map(entry => entry.url)
}

/** Prepend a rich history entry (deduped by url, capped) and persist. */
export function addHistoryEntry(entry: HistoryEntry, file = DEFAULT_HISTORY_FILE): HistoryEntry[] {
  const clean: HistoryEntry = {
    url: entry.url,
    ...(entry.title ? {title: entry.title} : {}),
    ...(entry.platform ? {platform: entry.platform} : {}),
    ...(entry.filepath ? {filepath: entry.filepath} : {}),
    downloadedAt: entry.downloadedAt ?? new Date().toISOString(),
  }
  const next = [clean, ...loadHistoryEntries(file).filter(item => item.url !== clean.url)].slice(0, LIMIT)
  try {
    const dir = path.dirname(file)
    fs.mkdirSync(dir, {recursive: true, mode: 0o700})
    fs.chmodSync(dir, 0o700)
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, {mode: 0o600})
    fs.chmodSync(file, 0o600)
  } catch {
    // history is a nicety — never let it break a download
  }
  return next
}

/** Prepend a url (deduped, capped) and persist. Returns the new list of urls. */
export function addToHistory(url: string, meta?: Omit<HistoryEntry, 'url'>, file = DEFAULT_HISTORY_FILE): string[] {
  return addHistoryEntry({url, ...meta}, file).map(entry => entry.url)
}
