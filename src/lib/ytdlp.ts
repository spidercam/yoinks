import {type ChildProcess, execFileSync, spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream, createWriteStream, rmSync} from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import type {AudioFormat, FilenameStyle} from './args.js'
import {publish} from './files.js'
import {formatBytes} from './format.js'
import {type Conversion, ensureQuickTimeCompatible, formatTimestamp, validateVideo} from './quicktime.js'

const SNAG_DIR = path.join(os.homedir(), '.snag', 'bin')
const RELEASE_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download'

function ytDlpAssetName(): string {
  if (process.platform === 'win32') return 'yt-dlp.exe'
  if (process.platform === 'darwin') return 'yt-dlp_macos'
  return process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux'
}

export function parseSha256Sums(content: string, assetName: string): string | undefined {
  for (const line of content.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim())
    if (match && match[2]!.trim() === assetName) return match[1]!.toLowerCase()
  }
  return undefined
}

export async function verifyFileSha256(filepath: string, expectedHex: string): Promise<void> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(filepath), hash)
  const actual = hash.digest('hex').toLowerCase()
  if (actual !== expectedHex.toLowerCase()) {
    throw new Error(`Checksum mismatch for ${path.basename(filepath)} (expected ${expectedHex}, got ${actual}).`)
  }
}

const commandOutputCache = new Map<string, string>()
const commandWorksCache = new Map<string, Promise<boolean>>()

export function getCachedCommandOutput(cmd: string, args: string[]): string | undefined {
  return commandOutputCache.get(`${cmd}\0${args.join('\0')}`)
}

// async on purpose: a spawnSync here blocks the event loop, which freezes
// the UI mid-frame — the user hits enter and sees nothing until it returns
function commandWorks(cmd: string, args: string[]): Promise<boolean> {
  const key = `${cmd}\0${args.join('\0')}`
  const cached = commandWorksCache.get(key)
  if (cached) return cached
  const promise = new Promise<boolean>(resolve => {
    let child: ChildProcess
    try {
      child = spawn(cmd, args, {stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000})
    } catch {
      resolve(false)
      return
    }
    let stdout = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', chunk => {
      if (stdout.length < 4096) stdout += chunk
    })
    child.on('error', () => resolve(false))
    child.on('close', code => {
      if (code === 0 && stdout) {
        commandOutputCache.set(key, stdout)
      }
      resolve(code === 0)
    })
  })
  commandWorksCache.set(key, promise)
  // Do not permanently cache failures in case the binary is downloaded later in the session.
  void promise.then(ok => {
    if (!ok) commandWorksCache.delete(key)
  })
  return promise
}

const GITHUB_RELEASE_DOWNLOAD_RE = /^(https:\/\/github\.com\/yt-dlp\/yt-dlp\/releases\/download\/[^/]+\/)/

export function resolveReleaseAssetUrl(sumsResponseUrl: string | undefined, asset: string): string {
  const match = sumsResponseUrl ? GITHUB_RELEASE_DOWNLOAD_RE.exec(sumsResponseUrl) : null
  if (match) return `${match[1]}${asset}`
  return `${RELEASE_BASE}/${asset}`
}

export async function downloadYtDlpBinary(dest: string, signal?: AbortSignal): Promise<string> {
  await fs.mkdir(path.dirname(dest), {recursive: true})
  const asset = ytDlpAssetName()
  const sumsUrl = `${RELEASE_BASE}/SHA2-256SUMS`
  const sumsResponse = await fetch(sumsUrl, {signal})
  if (!sumsResponse.ok) {
    throw new Error(`Could not fetch yt-dlp checksums (${sumsResponse.status}). Check your connection and try again.`)
  }
  const expectedHash = parseSha256Sums(await sumsResponse.text(), asset)
  if (!expectedHash) {
    throw new Error(`Could not find SHA-256 checksum for ${asset}.`)
  }
  const binaryUrl = resolveReleaseAssetUrl(sumsResponse.url, asset)
  const binaryResponse = await fetch(binaryUrl, {signal})
  if (!binaryResponse.ok || !binaryResponse.body) {
    throw new Error(`Could not download yt-dlp (${binaryResponse.status}). Check your connection and try again.`)
  }

  const tmp = `${dest}.${process.pid}.${Date.now()}.download`
  try {
    await pipeline(Readable.fromWeb(binaryResponse.body as never), createWriteStream(tmp), {signal})
    await verifyFileSha256(tmp, expectedHash)
    await fs.chmod(tmp, 0o755)
    await fs.rename(tmp, dest)
    return dest
  } catch (error) {
    await fs.rm(tmp, {force: true}).catch(() => {})
    throw error
  }
}

/**
 * Resolve a usable yt-dlp binary: system install first, then a previously
 * downloaded copy, then download the standalone binary from GitHub releases.
 */
export async function ensureYtDlp(onStatus: (message: string) => void, signal?: AbortSignal): Promise<string> {
  if (await commandWorks('yt-dlp', ['--version'])) return 'yt-dlp'

  const local = path.join(SNAG_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
  if (await commandWorks(local, ['--version'])) return local

  onStatus('first run: fetching yt-dlp…')
  return downloadYtDlpBinary(local, signal)
}

/**
 * Update whichever yt-dlp installation is active (Homebrew, system standalone,
 * or the copy managed in ~/.snag/bin). Failures are logged rather than fatal
 * so a snag update still succeeds.
 */
export async function updateYtDlp(onStatus: (message: string) => void): Promise<void> {
  if (await commandWorks('yt-dlp', ['--version'])) {
    let resolved = ''
    try {
      const whichCmd = process.platform === 'win32' ? 'where' : 'which'
      const binPath = execFileSync(whichCmd, ['yt-dlp'], {encoding: 'utf8'}).trim().split(/\r?\n/)[0] ?? ''
      if (binPath) resolved = await fs.realpath(binPath)
    } catch {
      // ignore path resolution errors
    }

    if (resolved && /\/(homebrew|Cellar\/yt-dlp)\//i.test(resolved) && (await commandWorks('brew', ['--version']))) {
      onStatus('Updating yt-dlp via Homebrew…')
      try {
        execFileSync('brew', ['upgrade', 'yt-dlp'], {stdio: 'inherit'})
      } catch {
        onStatus('yt-dlp Homebrew upgrade skipped (may already be up to date).')
      }
      return
    }

    onStatus('Updating yt-dlp…')
    try {
      execFileSync('yt-dlp', ['-U'], {stdio: 'inherit'})
    } catch {
      onStatus('Could not self-update system yt-dlp; update it with your package manager.')
    }
    return
  }

  const local = path.join(SNAG_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
  if (await commandWorks(local, ['--version'])) {
    onStatus('Updating bundled yt-dlp…')
    try {
      await downloadYtDlpBinary(local)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      onStatus(`Could not update bundled yt-dlp: ${detail}`)
    }
  }
}

/**
 * Find ffmpeg for stream merging, mp3 extraction, and QuickTime compatibility:
 * system install first, ffmpeg-static as fallback. Returns `'ffmpeg'` when on
 * PATH, an explicit binary path for ffmpeg-static, or `undefined` if neither exists.
 */
export async function findFfmpeg(): Promise<string | undefined> {
  if (await commandWorks('ffmpeg', ['-version'])) return 'ffmpeg'
  try {
    const mod = await import('ffmpeg-static')
    const ffmpegPath = (mod.default ?? mod) as unknown as string | null
    if (ffmpegPath && (await commandWorks(ffmpegPath, ['-version']))) return ffmpegPath
  } catch {
    // ffmpeg-static not installed or unsupported platform
  }
  return undefined
}

export type Chapter = {
  title: string
  start_time: number
  end_time: number
}

export type VideoInfo = {
  thumbnail?: string
  title: string
  uploader?: string
  duration?: number
  webpage_url?: string
  extractor_key?: string
  formats?: RawFormat[]
  chapters?: Chapter[]
  subtitles?: Record<string, unknown>
  automatic_captions?: Record<string, unknown>
}

export type PlaylistEntry = {
  id?: string
  title: string
  url: string
  duration?: number
  uploader?: string
}

export type PlaylistInfo = {
  title: string
  uploader?: string
  entries: PlaylistEntry[]
}

export function isPlaylistUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    if (parsed.searchParams.has('list')) return true
    if ((host.includes('youtube.com') || host.includes('youtu.be')) && parsed.pathname.includes('/playlist'))
      return true
    if (parsed.pathname.includes('/sets/') || parsed.pathname.includes('/playlist/')) return true
    return false
  } catch {
    return false
  }
}

export function availableSubLanguages(info?: VideoInfo): string[] {
  if (!info) return []
  const manual = Object.keys(info.subtitles ?? {}).filter(k => k !== 'live_chat')
  const auto = Object.keys(info.automatic_captions ?? {}).filter(k => k !== 'live_chat')
  const langs = [...new Set([...manual, ...auto])]
  langs.sort((a, b) => {
    const aEn = a === 'en' ? -2 : a.startsWith('en') ? -1 : 0
    const bEn = b === 'en' ? -2 : b.startsWith('en') ? -1 : 0
    if (aEn !== bEn) return aEn - bEn
    const aManual = manual.includes(a) ? 0 : 1
    const bManual = manual.includes(b) ? 0 : 1
    if (aManual !== bManual) return aManual - bManual
    return a.localeCompare(b)
  })
  return langs.slice(0, 8)
}

export async function probePlaylist(
  ytdlp: string,
  url: string,
  signal?: AbortSignal,
  opts?: {cookies?: string; proxy?: string},
): Promise<PlaylistInfo | undefined> {
  const args = ['--ignore-config', '--flat-playlist', '-J', '--no-warnings']
  if (opts?.cookies) args.push('--cookies-from-browser', opts.cookies)
  if (opts?.proxy) args.push('--proxy', opts.proxy)
  args.push(url)

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(ytdlp, args, {signal})
    activeChildren.add(child)
    let out = ''
    let stderr = ''
    child.stdout.on('data', chunk => (out += chunk))
    child.stderr.on('data', chunk => (stderr += chunk))
    child.on('error', error => {
      activeChildren.delete(child)
      reject(error)
    })
    child.on('close', code => {
      activeChildren.delete(child)
      if (code !== 0) reject(new Error(cleanYtDlpError(stderr) || `yt-dlp exited with code ${code}`))
      else resolve(out)
    })
  })

  let raw: {
    _type?: string
    title?: string
    uploader?: string
    entries?: Array<{
      id?: string
      title?: string
      url?: string
      webpage_url?: string
      duration?: number
      uploader?: string
    }>
  }
  try {
    raw = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (raw._type !== 'playlist' || !Array.isArray(raw.entries) || raw.entries.length <= 1) return undefined
  const entries: PlaylistEntry[] = []
  for (const item of raw.entries) {
    if (!item) continue
    const entryUrl =
      item.webpage_url ??
      (item.url && /^https?:\/\//i.test(item.url)
        ? item.url
        : item.id && /youtube\.com|youtu\.be/i.test(url)
          ? `https://www.youtube.com/watch?v=${item.id}`
          : undefined)
    if (!entryUrl) continue
    entries.push({
      id: item.id,
      title: item.title || item.id || entryUrl,
      url: entryUrl,
      duration: typeof item.duration === 'number' ? item.duration : undefined,
      uploader: item.uploader,
    })
  }
  if (entries.length <= 1) return undefined
  return {
    title: raw.title || 'Playlist',
    uploader: raw.uploader,
    entries,
  }
}

type RawFormat = {
  format_id: string
  ext?: string
  vcodec?: string
  acodec?: string
  height?: number
  width?: number
  fps?: number
  dynamic_range?: string
  abr?: number
  tbr?: number
  filesize?: number
  filesize_approx?: number
}

export type ProbeResult = {
  info: VideoInfo
  /** Raw -J output kept in memory so downloads can skip re-extraction via --load-info-json. */
  infoJson: string
}

export async function probe(
  ytdlp: string,
  url: string,
  signal?: AbortSignal,
  opts?: {cookies?: string; proxy?: string},
): Promise<ProbeResult> {
  const args = ['--ignore-config', '-J', '--no-playlist', '--no-warnings']
  if (opts?.cookies) args.push('--cookies-from-browser', opts.cookies)
  if (opts?.proxy) args.push('--proxy', opts.proxy)
  args.push(url)

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(ytdlp, args, {signal})
    activeChildren.add(child)
    let out = ''
    let stderr = ''
    child.stdout.on('data', chunk => (out += chunk))
    child.stderr.on('data', chunk => (stderr += chunk))
    child.on('error', error => {
      activeChildren.delete(child)
      reject(error)
    })
    child.on('close', code => {
      activeChildren.delete(child)
      if (code !== 0) {
        reject(new Error(cleanYtDlpError(stderr) || `yt-dlp exited with code ${code}`))
      } else {
        resolve(out)
      }
    })
  })

  let info: VideoInfo
  try {
    info = JSON.parse(stdout) as VideoInfo
  } catch {
    throw new Error('Could not parse video info from yt-dlp.')
  }

  return {info, infoJson: stdout}
}

export type DownloadChoice = {
  label: string
  kind: 'video' | 'audio' | 'original'
  args: string[]
}

const MAX_VIDEO_CHOICES = 8

export function buildChoices(info: VideoInfo, audioFormat: AudioFormat = 'mp3'): DownloadChoice[] {
  const formats = info.formats ?? []
  const choices: DownloadChoice[] = []

  const audioOnly = formats.filter(f => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
  const bestAudio = [...audioOnly].sort((a, b) => (b.abr ?? b.tbr ?? 0) - (a.abr ?? a.tbr ?? 0))[0]
  const audioSize = bestAudio?.filesize ?? bestAudio?.filesize_approx

  const videos = formats.filter(f => f.vcodec && f.vcodec !== 'none' && f.height)
  const heights = [...new Set(videos.map(f => f.height as number))].sort((a, b) => b - a)

  for (const height of heights.slice(0, MAX_VIDEO_CHOICES)) {
    const candidates = videos.filter(f => f.height === height)
    const best = [...candidates].sort((a, b) => scoreVideo(b) - scoreVideo(a))[0]!
    const muxed = best.acodec && best.acodec !== 'none'
    const size = (best.filesize ?? best.filesize_approx ?? 0) + (muxed ? 0 : (audioSize ?? 0))
    const sizeLabel = size > 0 ? ` · ~${formatBytes(size)}` : ''
    const fpsSuffix = best.fps && best.fps >= 48 ? String(Math.round(best.fps)) : ''
    const hdrBadge = best.dynamic_range && best.dynamic_range.toUpperCase() !== 'SDR' ? ' · HDR' : ''
    choices.push({
      kind: 'video',
      label: `${height}p${fpsSuffix}${hdrBadge} · mp4${sizeLabel}`,
      args: [
        '-f',
        `bv*[height=${height}][vcodec^=avc]+ba[acodec^=mp4a]/bv*[height=${height}][vcodec^=avc]+ba/b[height=${height}][vcodec^=avc]/bv*[height=${height}]+ba/b[height=${height}]/bv*[height<=${height}]+ba/b`,
        '--merge-output-format',
        'mp4',
      ],
    })
  }

  if (choices.length === 0) {
    choices.push({
      kind: 'video',
      label: 'best available · mp4',
      args: [
        '-f',
        'bv*[vcodec^=avc]+ba[acodec^=mp4a]/bv*[vcodec^=avc]+ba/b[vcodec^=avc]/bv*+ba/b',
        '--merge-output-format',
        'mp4',
      ],
    })
  }

  const audioSizeLabel = audioSize ? ` · ~${formatBytes(audioSize)}` : ''
  choices.push({
    kind: 'audio',
    label: `audio only · ${audioFormat}${audioSizeLabel}`,
    args: ['-f', 'ba/b', '-x', '--audio-format', audioFormat, '--audio-quality', '0'],
  })

  return choices
}

function scoreVideo(f: RawFormat): number {
  let score = f.tbr ?? 0
  if (f.ext === 'mp4') score += 10_000
  if (f.vcodec?.startsWith('avc')) score += 5_000
  return score
}

export type DownloadProgress = {
  downloadedBytes: number
  totalBytes?: number
  speed?: number
  eta?: number
  part: number
  /** How many files this download resolves to (video+audio merges are 2). */
  totalParts: number
}

export type DownloadHandlers = {
  onProgress: (progress: DownloadProgress) => void
  onProcessing: (progress?: Conversion) => void
}

const PROGRESS_PREFIX = 'SNAG|'
const PROGRESS_TEMPLATE = `${PROGRESS_PREFIX}%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s`
const FILE_PREFIX = 'SNAG_FILE:'

const activeChildren = new Set<ChildProcess>()
process.on('exit', () => {
  for (const child of activeChildren) child.kill('SIGTERM')
})

export type DownloadOptions = {
  ytdlp: string
  ffmpegLocation?: string
  url: string
  /** When set, reuse the probe's metadata instead of re-extracting — starts much faster. */
  infoJson?: string
  choice: DownloadChoice
  outDir: string
  cookies?: string
  proxy?: string
  archive?: string
  playlist?: boolean
  subs?: boolean | string
  sponsorBlock?: boolean | string
  embedMeta?: boolean
  splitChapters?: boolean
  limitRate?: string
  filenameStyle?: FilenameStyle
  template?: string
  start?: number
  end?: number
}

export function resolveOutputTemplate(opts: Pick<DownloadOptions, 'playlist' | 'filenameStyle' | 'template'>): string {
  if (opts.template) return opts.template
  const prefix = opts.playlist ? '%(playlist_index)02d - ' : ''
  if (opts.filenameStyle === 'uploader') return `${prefix}%(uploader).30s - %(title).60s.%(ext)s`
  if (opts.filenameStyle === 'date') return `${prefix}%(upload_date)s - %(title).60s.%(ext)s`
  return `${prefix}%(title).60s.%(ext)s`
}

export async function download(
  opts: DownloadOptions,
  handlers: DownloadHandlers,
  signal?: AbortSignal,
): Promise<string> {
  const files = await downloadAll(opts, handlers, signal)
  return files[0]!
}

export async function downloadAll(
  opts: DownloadOptions,
  handlers: DownloadHandlers,
  signal?: AbortSignal,
): Promise<string[]> {
  await fs.mkdir(opts.outDir, {recursive: true})
  const staging = await fs.mkdtemp(path.join(path.resolve(opts.outDir), '.snag-'))
  const metadata = opts.infoJson && !opts.playlist ? path.join(staging, '.probe.json') : undefined
  const cleanup = () => {
    try {
      if (metadata) rmSync(metadata, {force: true})
    } catch {
      // Best effort during synchronous process shutdown.
    }
  }
  const published: string[] = []
  if (metadata) process.once('exit', cleanup)
  try {
    signal?.throwIfAborted()
    if (metadata && opts.infoJson) await fs.writeFile(metadata, opts.infoJson, {mode: 0o600, flag: 'wx'})
    const results = await runDownload({...opts, outDir: staging}, handlers, signal, metadata)
    signal?.throwIfAborted()
    for (const result of results) {
      signal?.throwIfAborted()
      published.push(await publish(result, path.join(path.resolve(opts.outDir), path.basename(result))))
    }
    return published
  } catch (error) {
    const failures: unknown[] = []
    for (const file of published) {
      try {
        await fs.rm(file, {force: true})
      } catch (failure) {
        failures.push(failure)
      }
    }
    if (failures.length) throw new AggregateError([error, ...failures], 'Download failed and rollback was incomplete')
    throw error
  } finally {
    try {
      await fs.rm(staging, {recursive: true, force: true})
    } finally {
      if (metadata) process.off('exit', cleanup)
    }
  }
}

async function runDownload(
  opts: DownloadOptions,
  handlers: DownloadHandlers,
  signal?: AbortSignal,
  infoJsonPath?: string,
) {
  if (opts.archive) {
    await fs.mkdir(path.dirname(path.resolve(opts.archive)), {recursive: true})
  }
  const outputTemplate = resolveOutputTemplate(opts)
  const extraArgs: string[] = []
  if (opts.subs && opts.choice.kind !== 'audio') {
    extraArgs.push('--write-subs', '--write-auto-subs', '--embed-subs')
    if (typeof opts.subs === 'string') extraArgs.push('--sub-langs', opts.subs)
  }
  if (opts.sponsorBlock) {
    extraArgs.push('--sponsorblock-remove', typeof opts.sponsorBlock === 'string' ? opts.sponsorBlock : 'default')
  }
  if (opts.embedMeta) {
    extraArgs.push('--embed-metadata', '--embed-thumbnail')
  }
  if (opts.splitChapters) {
    extraArgs.push('--split-chapters')
  }
  if (opts.limitRate) {
    extraArgs.push('--limit-rate', opts.limitRate)
  }
  if (opts.archive) {
    extraArgs.push('--download-archive', path.resolve(opts.archive))
  }
  if (opts.start !== undefined || opts.end !== undefined) {
    const startStr = opts.start !== undefined ? formatTimestamp(opts.start) : '00:00:00'
    const endStr = opts.end !== undefined ? formatTimestamp(opts.end) : 'inf'
    extraArgs.push('--download-sections', `*${startStr}-${endStr}`, '--force-keyframes-at-cuts')
  }
  const args = [
    '--ignore-config',
    ...(opts.cookies ? ['--cookies-from-browser', opts.cookies] : []),
    ...(opts.proxy ? ['--proxy', opts.proxy] : []),
    ...(infoJsonPath ? ['--load-info-json', infoJsonPath] : [opts.url]),
    ...opts.choice.args,
    ...extraArgs,
    opts.playlist ? '--yes-playlist' : '--no-playlist',
    '--no-warnings',
    '--newline',
    // --print implies --quiet, which suppresses progress bars and the
    // [Merger]/[ExtractAudio] lines we detect the processing phase from
    '--no-quiet',
    '--progress',
    '--progress-template',
    `download:${PROGRESS_TEMPLATE}`,
    '--print',
    `after_move:${FILE_PREFIX}%(filepath)s`,
    '--no-simulate',
    '-o',
    path.join(opts.outDir, outputTemplate),
  ]
  if (opts.ffmpegLocation && opts.ffmpegLocation !== 'ffmpeg') {
    args.push('--ffmpeg-location', opts.ffmpegLocation)
  }

  const downloadedPaths = await new Promise<string[]>((resolve, reject) => {
    const child = spawn(opts.ytdlp, args, {signal})
    activeChildren.add(child)

    let stderr = ''
    let sawArchiveSkip = false
    const filepaths: string[] = []
    let part = 0
    let totalParts = 1
    let lastDownloaded = 0
    let buffer = ''
    const processLine = (rawLine: string) => {
      const line = rawLine.trim()
      if (!line) return
      if (line.includes('has already been recorded in the archive')) {
        sawArchiveSkip = true
      }
      if (line.startsWith(PROGRESS_PREFIX)) {
        const [downloaded, total, totalEstimate, speed, eta] = line.slice(PROGRESS_PREFIX.length).split('|')
        const downloadedBytes = toNumber(downloaded) ?? 0
        if (downloadedBytes < lastDownloaded) part++
        lastDownloaded = downloadedBytes
        handlers.onProgress({
          downloadedBytes,
          totalBytes: toNumber(total) ?? toNumber(totalEstimate),
          speed: toNumber(speed),
          eta: toNumber(eta),
          part,
          totalParts,
        })
      } else if (line.includes('Downloading 1 format(s):')) {
        // "[info] xxx: Downloading 1 format(s): 395+251" — each id is one file
        part = 0
        lastDownloaded = 0
        totalParts = (line.split('format(s):')[1] ?? '').trim().split('+').length
      } else if (line.includes('[Merger]') || line.includes('[ExtractAudio]')) {
        handlers.onProcessing()
      } else if (line.startsWith(FILE_PREFIX)) {
        const filepath = line.slice(FILE_PREFIX.length)
        if (filepath && !filepaths.includes(filepath)) filepaths.push(filepath)
      }
    }
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const rawLine of lines) processLine(rawLine)
    })
    child.stderr.on('data', chunk => (stderr += chunk))
    child.on('error', error => {
      activeChildren.delete(child)
      reject(error)
    })
    child.on('close', code => {
      activeChildren.delete(child)
      if (buffer) {
        processLine(buffer)
        buffer = ''
      }
      if (signal?.aborted) {
        reject(new Error('Download cancelled.'))
        return
      }
      if (code === 0 && filepaths.length > 0) {
        resolve(filepaths)
      } else if (code === 0 && opts.archive && (sawArchiveSkip || stderr.includes('has already been recorded'))) {
        resolve([])
      } else {
        reject(new Error(cleanYtDlpError(stderr) || `Download failed (yt-dlp exit code ${code}).`))
      }
    })
  })

  let resolvedPaths = downloadedPaths
  if (opts.splitChapters && resolvedPaths.length > 0) {
    const dirEntries = (await fs.readdir(opts.outDir))
      .filter(name => !name.startsWith('.'))
      .map(name => path.join(opts.outDir, name))
      .sort()
    const chapterFiles = dirEntries.filter(entry => !resolvedPaths.includes(entry))
    if (chapterFiles.length > 0) {
      resolvedPaths = chapterFiles
    }
  }

  const outputs: string[] = []
  const ffmpegCmd = opts.choice.kind !== 'audio' ? (opts.ffmpegLocation ?? (await findFfmpeg())) : undefined
  for (const downloadedPath of resolvedPaths) {
    if (path.dirname(downloadedPath) !== opts.outDir || !(await fs.lstat(downloadedPath)).isFile()) {
      throw new Error('Unexpected download path')
    }
    if (opts.choice.kind === 'original') {
      if (!ffmpegCmd) throw new Error('ffmpeg is required to validate video.')
      await validateVideo(ffmpegCmd, downloadedPath, signal)
      outputs.push(downloadedPath)
    } else if (opts.choice.kind === 'video') {
      outputs.push(
        await ensureQuickTimeCompatible(downloadedPath, ffmpegCmd, {
          onProcessing: handlers.onProcessing,
          preserveSubs: Boolean(opts.subs),
          signal,
        }),
      )
    } else {
      outputs.push(downloadedPath)
    }
  }
  return outputs
}

function toNumber(value: string | undefined): number | undefined {
  if (!value || value === 'NA' || value === 'None') return undefined
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : undefined
}

function cleanYtDlpError(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.startsWith('ERROR:'))
  const last = lines.at(-1)
  return last ? last.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '') : ''
}

const AUTH_ERROR_PATTERNS = [
  /sign in to confirm/i,
  /not a bot/i,
  /--cookies(?:-from-browser)?/i,
  /age[- ]restricted/i,
  /confirm your age/i,
  /login required/i,
  /logged[- ]in/i,
  /authentication/i,
  /members[- ]only/i,
  /private video/i,
  /http error 40[13]/i,
  /only available to/i,
]

/**
 * Returns true when an error message looks like an auth, cookie, age-gate, or
 * bot-check failure that may succeed when retried with browser cookies.
 */
export function isAuthOrBotError(message: string): boolean {
  return AUTH_ERROR_PATTERNS.some(pattern => pattern.test(message))
}

export type ThumbnailDownloadOptions = {
  ytdlp: string
  ffmpegLocation?: string
  url: string
  outDir: string
  cookies?: string
  proxy?: string
  filenameStyle?: FilenameStyle
  template?: string
}

/**
 * Download only the video's cover thumbnail (converted to PNG when FFmpeg is
 * available) and publish it to `outDir`.
 */
export async function downloadThumbnail(opts: ThumbnailDownloadOptions, signal?: AbortSignal): Promise<string> {
  await fs.mkdir(opts.outDir, {recursive: true})
  const staging = await fs.mkdtemp(path.join(path.resolve(opts.outDir), '.snag-thumb-'))
  try {
    const outputTemplate = resolveOutputTemplate({
      playlist: false,
      filenameStyle: opts.filenameStyle,
      template: opts.template,
    })
    const args = [
      '--ignore-config',
      ...(opts.cookies ? ['--cookies-from-browser', opts.cookies] : []),
      ...(opts.proxy ? ['--proxy', opts.proxy] : []),
      '--skip-download',
      '--no-playlist',
      '--no-warnings',
      '--write-thumbnail',
      ...(opts.ffmpegLocation ? ['--convert-thumbnails', 'png'] : []),
      ...(opts.ffmpegLocation && opts.ffmpegLocation !== 'ffmpeg' ? ['--ffmpeg-location', opts.ffmpegLocation] : []),
      '-o',
      path.join(staging, outputTemplate),
      opts.url,
    ]
    await new Promise<void>((resolve, reject) => {
      const child = spawn(opts.ytdlp, args, {signal})
      activeChildren.add(child)
      let stderr = ''
      child.stderr.on('data', chunk => (stderr += chunk))
      child.on('error', error => {
        activeChildren.delete(child)
        reject(error)
      })
      child.on('close', code => {
        activeChildren.delete(child)
        if (signal?.aborted) {
          reject(new Error('Download cancelled.'))
          return
        }
        if (code === 0) resolve()
        else reject(new Error(cleanYtDlpError(stderr) || `Thumbnail download failed (yt-dlp exit code ${code}).`))
      })
    })
    const images = (await fs.readdir(staging)).filter(name => /\.(png|jpe?g|webp)$/i.test(name)).sort()
    if (!images.length) throw new Error('No thumbnail available for this video.')
    const file = images[0]!
    return await publish(path.join(staging, file), path.join(path.resolve(opts.outDir), file))
  } finally {
    await fs.rm(staging, {recursive: true, force: true})
  }
}
