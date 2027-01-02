import {execFileSync} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {formatBytes, formatDuration, formatEta} from './format.js'
import {addToHistory} from './history.js'
import {localFile} from './local.js'
import {sendNotification} from './notify.js'
import {exportGif, extractAudio, extractFrame, type OptimizeOptions, optimize, type Preset} from './optimize.js'
import {directChoice, type preferences} from './options.js'
import {detectPlatform, isProbablyUrl} from './platforms.js'
import {type Conversion, inspectStreams} from './quicktime.js'
import {downloadTranscript, type TranscriptFormat} from './transcript.js'
import {
  availableSubLanguages,
  buildChoices,
  downloadAll,
  downloadThumbnail,
  ensureYtDlp,
  findFfmpeg,
  getCachedCommandOutput,
  probe,
} from './ytdlp.js'

export function conversionLabel(p: Conversion) {
  return `converting · ${p.speed.toFixed(1)}×${p.eta ? ` · ${formatEta(p.eta)} left` : ''}`
}

export type DoctorDeps = {
  findFfmpeg?: typeof findFfmpeg
  ensureYtDlp?: typeof ensureYtDlp
  execFileSync?: typeof execFileSync
  log?: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
  platform?: NodeJS.Platform
}

export async function doctor(deps: DoctorDeps = {}) {
  const _findFfmpeg = deps.findFfmpeg ?? findFfmpeg
  const _ensureYtDlp = deps.ensureYtDlp ?? ensureYtDlp
  const _execFileSync = deps.execFileSync ?? execFileSync
  const log = deps.log ?? console.log
  const error = deps.error ?? console.error
  const platform = deps.platform ?? process.platform

  log('Node', process.version, process.execPath)
  log('CLI', process.argv[1])
  const [ffmpeg, ytdlp] = await Promise.all([_findFfmpeg(), _ensureYtDlp(error)])
  const cachedYtDlp = deps.execFileSync ? undefined : getCachedCommandOutput(ytdlp, ['--version'])
  const ytdlpVersion = (cachedYtDlp ?? _execFileSync(ytdlp, ['--version'], {encoding: 'utf8'})).trim()
  log(ytdlp, ytdlpVersion)
  if (!ffmpeg) throw new Error('Missing FFmpeg')
  const cachedFfmpeg = deps.execFileSync ? undefined : getCachedCommandOutput(ffmpeg, ['-version'])
  const ffmpegVersion = (cachedFfmpeg ?? _execFileSync(ffmpeg, ['-version'], {encoding: 'utf8'})).split('\n')[0]
  log(ffmpeg, ffmpegVersion)
  if (platform === 'darwin') {
    const encoders = _execFileSync(ffmpeg, ['-hide_banner', '-encoders'], {encoding: 'utf8'})
    log('VideoToolbox H.264 encoder listed:', encoders.includes('h264_videotoolbox'))
    log('VideoToolbox HEVC encoder listed:', encoders.includes('hevc_videotoolbox'))
  }
}

export type BatchOptions = {
  playlist?: boolean
  optimize?: Preset
  optimizeOptions?: OptimizeOptions
  gif?: boolean
  gifFps?: number
  gifWidth?: number
  subs?: boolean | string
  transcript?: TranscriptFormat
  thumbnail?: boolean
  splitChapters?: boolean
  sponsorBlock?: boolean | string
  embedMeta?: boolean
  limitRate?: string
  proxy?: string
  archive?: string
  notify?: boolean
  json?: boolean
  dryRun?: boolean
  template?: string
  start?: number
  end?: number
  keepOriginal?: boolean
  concurrency?: number
}

export type BatchDeps = {
  findFfmpeg?: typeof findFfmpeg
  ensureYtDlp?: typeof ensureYtDlp
  probe?: typeof probe
  downloadAll?: typeof downloadAll
  downloadTranscript?: typeof downloadTranscript
  downloadThumbnail?: typeof downloadThumbnail
  optimize?: typeof optimize
  exportGif?: typeof exportGif
  extractAudio?: typeof extractAudio
  extractFrame?: typeof extractFrame
  inspectStreams?: typeof inspectStreams
  sendNotification?: typeof sendNotification
  addToHistory?: typeof addToHistory
  localFile?: typeof localFile
  rm?: typeof fs.rm
  log?: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
}

type JsonBatchItem = {
  input: string
  status: 'ok' | 'skipped' | 'dry-run' | 'error'
  files?: string[]
  summary?: string
  error?: string
  info?: {
    title?: string
    uploader?: string
    platform?: string
    duration?: number
    thumbnail?: string
    formats?: string[]
    chapters?: Array<{title: string; start: number; end: number}>
    subtitles?: string[]
    streams?: {video?: string; audio?: string; subtitle?: boolean; size?: number}
  }
}

export async function batch(
  urls: string[],
  options: ReturnType<typeof preferences>,
  opts?: BatchOptions,
  deps: BatchDeps = {},
) {
  const _findFfmpeg = deps.findFfmpeg ?? findFfmpeg
  const _ensureYtDlp = deps.ensureYtDlp ?? ensureYtDlp
  const _probe = deps.probe ?? probe
  const _downloadAll = deps.downloadAll ?? downloadAll
  const _downloadTranscript = deps.downloadTranscript ?? downloadTranscript
  const _downloadThumbnail = deps.downloadThumbnail ?? downloadThumbnail
  const _optimize = deps.optimize ?? optimize
  const _exportGif = deps.exportGif ?? exportGif
  const _extractAudio = deps.extractAudio ?? extractAudio
  const _extractFrame = deps.extractFrame ?? extractFrame
  const _inspectStreams = deps.inspectStreams ?? inspectStreams
  const _sendNotification = deps.sendNotification ?? sendNotification
  const _addToHistory = deps.addToHistory ?? addToHistory
  const _localFile = deps.localFile ?? localFile
  const _rm = deps.rm ?? fs.rm
  const log = deps.log ?? console.log
  const error = deps.error ?? console.error
  const jsonMode = Boolean(opts?.json)
  const quietError = (...args: unknown[]) => {
    if (!jsonMode) error(...args)
  }
  const jsonItems: Array<JsonBatchItem | undefined> = Array.from({length: urls.length})
  let completedCount = 0
  let failedCount = 0
  let lastSavedFile = ''

  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  const concurrency = Math.max(1, Math.min(opts?.concurrency ?? 1, urls.length || 1))
  const parallel = concurrency > 1
  const inlineProgress = concurrency === 1 && !jsonMode
  let wroteInline = false
  const writeInline = (text: string) => {
    if (!inlineProgress || !process.stderr.isTTY) return
    process.stderr.write(`\r${text}\x1b[K`)
    wroteInline = true
  }
  const finishInline = () => {
    if (!wroteInline) return
    process.stderr.write('\n')
    wroteInline = false
  }
  try {
    let ytdlpPromise: Promise<string> | undefined
    const getYtDlp = () => {
      ytdlpPromise ??= _ensureYtDlp(quietError, controller.signal)
      return ytdlpPromise
    }
    const ffmpegLocation = await _findFfmpeg()
    if (!ffmpegLocation && !opts?.transcript && !opts?.dryRun) throw new Error('Missing FFmpeg')
    const choice = directChoice(opts?.optimize ? {...options, format: 'original', height: 0} : options)
    const optSettings: OptimizeOptions = opts?.optimizeOptions ?? {output: options.output, height: 0}
    const localPreset: Preset = opts?.optimize ?? options.preset ?? 'balanced'
    const activeProxy = opts?.proxy ?? options.proxy
    const activeArchive = opts?.archive ?? options.archive
    const activeNotify = opts?.notify ?? options.notify

    const processItem = async (index: number, url: string) => {
      if (controller.signal.aborted) return
      const remote = isProbablyUrl(url)
      const label = opts?.dryRun
        ? 'info'
        : opts?.transcript
          ? `transcript · ${opts.transcript}`
          : opts?.thumbnail
            ? remote
              ? 'thumbnail'
              : 'frame'
            : !remote
              ? localPreset
              : (opts?.optimize ?? choice.label)
      const itemTag = `[${index + 1}/${urls.length}]`
      const itemContext = `${itemTag} ${url}`
      let lastParallelBucket = -1
      let lastParallelPhase = ''
      const reportParallelProgress = (phase: string, pct: number, detail?: string) => {
        if (!parallel || jsonMode) return
        const bucket = Math.floor(pct / 25)
        if (phase === lastParallelPhase && bucket <= lastParallelBucket) return
        if (bucket === 0 && lastParallelPhase === phase) return
        lastParallelPhase = phase
        lastParallelBucket = bucket
        if (bucket > 0 && bucket < 4) {
          quietError(`${itemTag} ${phase} ${bucket * 25}%${detail ? ` (${detail})` : ''}`)
        }
      }
      quietError(`${itemTag} ${label}${remote && opts?.playlist ? ' · playlist' : ''}${parallel ? ` · ${url}` : ''}`)
      try {
        if (opts?.dryRun) {
          if (remote) {
            const ytdlp = await getYtDlp()
            const {info} = await _probe(ytdlp, url, controller.signal, {cookies: options.cookies, proxy: activeProxy})
            const formats = buildChoices(info, options.audioFormat ?? 'mp3').map(c => c.label)
            const chapters = (info.chapters ?? []).map(c => ({title: c.title, start: c.start_time, end: c.end_time}))
            const subtitles = availableSubLanguages(info)
            const platform = detectPlatform(url).label
            jsonItems[index] = {
              input: url,
              status: 'dry-run',
              info: {
                title: info.title,
                uploader: info.uploader,
                platform,
                duration: info.duration,
                thumbnail: info.thumbnail,
                formats,
                chapters,
                subtitles,
              },
            }
            if (!jsonMode) {
              const duration = info.duration ? ` · ${formatDuration(info.duration)}` : ''
              log(`${info.title}${info.uploader ? ` — ${info.uploader}` : ''}${duration} [${platform}]`)
              log(`  formats: ${formats.slice(0, 5).join(', ')}`)
              if (chapters.length) log(`  chapters: ${chapters.length}`)
              if (subtitles.length) log(`  subtitles: ${subtitles.join(', ')}`)
            }
          } else {
            const resolved = _localFile(url, {anyFile: true}) ?? url
            const stat = await fs.stat(resolved)
            let duration = 0
            const streams = ffmpegLocation
              ? await _inspectStreams(ffmpegLocation, resolved, controller.signal, s => {
                  duration = s
                })
              : {}
            jsonItems[index] = {
              input: url,
              status: 'dry-run',
              info: {
                title: path.basename(resolved),
                duration: duration || undefined,
                streams: {
                  video: streams.video?.codec,
                  audio: streams.audio?.codec,
                  subtitle: streams.subtitle,
                  size: stat.size,
                },
              },
            }
            if (!jsonMode) {
              const dur = duration ? ` · ${formatDuration(duration)}` : ''
              const codecs = [streams.video?.codec, streams.audio?.codec].filter(Boolean).join(' + ')
              log(`${path.basename(resolved)} · ${formatBytes(stat.size)}${dur}${codecs ? ` · ${codecs}` : ''}`)
            }
          }
          completedCount++
          return
        }

        if (opts?.transcript) {
          const ytdlp = await getYtDlp()
          const subFiles = await _downloadTranscript(
            {
              ytdlp,
              url,
              outDir: options.output,
              format: opts.transcript,
              langs: typeof opts.subs === 'string' ? opts.subs : undefined,
              cookies: options.cookies,
              proxy: activeProxy,
              filenameStyle: options.filenameStyle,
              template: opts.template,
            },
            controller.signal,
          )
          _addToHistory(url)
          completedCount++
          lastSavedFile = subFiles.at(-1) ?? lastSavedFile
          jsonItems[index] = {input: url, status: 'ok', files: subFiles}
          if (!jsonMode) {
            for (const f of subFiles) log(f)
          }
          return
        }

        if (opts?.thumbnail) {
          if (remote) {
            const ytdlp = await getYtDlp()
            const thumbPath = await _downloadThumbnail(
              {
                ytdlp,
                ffmpegLocation,
                url,
                outDir: options.output,
                cookies: options.cookies,
                proxy: activeProxy,
                filenameStyle: options.filenameStyle,
                template: opts.template,
              },
              controller.signal,
            )
            _addToHistory(url)
            completedCount++
            lastSavedFile = thumbPath
            jsonItems[index] = {input: url, status: 'ok', files: [thumbPath]}
            if (!jsonMode) log(thumbPath)
          } else {
            if (!ffmpegLocation) throw new Error('Missing FFmpeg')
            const resolved = _localFile(url, {anyFile: true}) ?? url
            const frameResult = await _extractFrame(
              resolved,
              ffmpegLocation,
              {output: options.output, start: opts.start},
              controller.signal,
            )
            completedCount++
            lastSavedFile = frameResult.filepath
            jsonItems[index] = {input: url, status: 'ok', files: [frameResult.filepath], summary: frameResult.summary}
            quietError(parallel ? `${itemContext}: ${frameResult.summary}` : frameResult.summary)
            if (!jsonMode) log(frameResult.filepath)
          }
          return
        }

        const ytdlp = remote ? await getYtDlp() : ''
        const files = !remote
          ? [_localFile(url, {anyFile: true}) ?? url]
          : await _downloadAll(
              {
                url,
                choice,
                ytdlp,
                ffmpegLocation,
                outDir: options.output,
                cookies: options.cookies,
                proxy: activeProxy,
                archive: activeArchive,
                playlist: opts?.playlist,
                subs: opts?.subs,
                sponsorBlock: opts?.sponsorBlock ?? options.sponsorBlock,
                embedMeta: opts?.embedMeta ?? options.embedMeta,
                splitChapters: opts?.splitChapters,
                limitRate: opts?.limitRate ?? options.limitRate,
                filenameStyle: options.filenameStyle,
                template: opts?.template,
                start: opts?.start,
                end: opts?.end,
              },
              {
                onProgress: p => {
                  if (p.totalBytes) {
                    const pct = Math.round((100 * p.downloadedBytes) / p.totalBytes)
                    writeInline(`Downloading ${pct}%`)
                    reportParallelProgress('Downloading', pct)
                  }
                },
                onProcessing: p => {
                  if (p) {
                    const pct = Math.round(p.fraction * 100)
                    const conv = conversionLabel(p)
                    writeInline(`${pct}% ${conv}`)
                    reportParallelProgress('Processing', pct, conv)
                  }
                },
              },
              controller.signal,
            )
        finishInline()
        if (remote && files.length === 0 && activeArchive) {
          quietError(`${itemTag} already in archive · skipped`)
          jsonItems[index] = {input: url, status: 'skipped', summary: 'already in archive'}
          return
        }
        if (remote) _addToHistory(url)
        const producedFiles: string[] = []
        const summaries: string[] = []
        for (const file of files) {
          if (opts?.gif) {
            if (!ffmpegLocation) throw new Error('Missing FFmpeg')
            const gifResult = await _exportGif(
              file,
              ffmpegLocation,
              {
                output: options.output,
                fps: opts.gifFps,
                width: opts.gifWidth,
                start: remote ? undefined : opts?.start,
                end: remote ? undefined : opts?.end,
              },
              controller.signal,
              p => {
                if (p) {
                  const pct = Math.round(p.fraction * 100)
                  const conv = conversionLabel(p)
                  writeInline(`${pct}% ${conv}`)
                  reportParallelProgress('GIF', pct, conv)
                } else {
                  writeInline('Exporting GIF…')
                }
              },
            )
            finishInline()
            if (remote && opts?.keepOriginal === false && gifResult.filepath !== file) {
              await _rm(file, {force: true}).catch(() => {})
            }
            quietError(parallel ? `${itemContext}: ${gifResult.summary}` : gifResult.summary)
            producedFiles.push(gifResult.filepath)
            summaries.push(gifResult.summary)
            if (!jsonMode) log(gifResult.filepath)
            continue
          }
          if (!remote && !opts?.optimize && options.format === 'audio') {
            if (!ffmpegLocation) throw new Error('Missing FFmpeg')
            const audioResult = await _extractAudio(
              file,
              ffmpegLocation,
              {
                output: options.output,
                format: options.audioFormat ?? 'mp3',
                start: opts?.start,
                end: opts?.end,
              },
              controller.signal,
              p => {
                if (p) {
                  const pct = Math.round(p.fraction * 100)
                  const conv = conversionLabel(p)
                  writeInline(`${pct}% ${conv}`)
                  reportParallelProgress('Audio', pct, conv)
                } else {
                  writeInline('Extracting audio…')
                }
              },
            )
            finishInline()
            quietError(parallel ? `${itemContext}: ${audioResult.summary}` : audioResult.summary)
            producedFiles.push(audioResult.filepath)
            summaries.push(audioResult.summary)
            if (!jsonMode) log(audioResult.filepath)
            continue
          }
          if (!opts?.optimize && remote) {
            producedFiles.push(file)
            if (!jsonMode) log(file)
            continue
          }
          if (!ffmpegLocation) throw new Error('Missing FFmpeg')
          // For remote downloads, trimming was already applied by yt-dlp --download-sections.
          const itemOptSettings: OptimizeOptions = remote
            ? {...optSettings, start: undefined, end: undefined, subs: Boolean(opts?.subs)}
            : {...optSettings, start: opts?.start, end: opts?.end, subs: Boolean(opts?.subs)}
          const result = await _optimize(file, ffmpegLocation, localPreset, itemOptSettings, controller.signal, p => {
            if (p) {
              const pct = Math.round(p.fraction * 100)
              const conv = conversionLabel(p)
              writeInline(`${pct}% ${conv}`)
              reportParallelProgress('Optimizing', pct, conv)
            } else {
              writeInline('Optimizing…')
            }
          })
          finishInline()
          if (remote && opts?.keepOriginal === false && result.filepath !== file) {
            await _rm(file, {force: true}).catch(() => {})
          }
          quietError(parallel ? `${itemContext}: ${result.summary}` : result.summary)
          producedFiles.push(result.filepath)
          summaries.push(result.summary)
          if (!jsonMode) log(result.filepath)
        }
        completedCount++
        lastSavedFile = producedFiles.at(-1) ?? lastSavedFile
        jsonItems[index] = {
          input: url,
          status: 'ok',
          files: producedFiles,
          ...(summaries.length ? {summary: summaries.join('; ')} : {}),
        }
      } catch (err) {
        finishInline()
        failedCount++
        const message = err instanceof Error ? err.message : String(err)
        jsonItems[index] = {input: url, status: 'error', error: message}
        quietError(parallel ? `${itemContext}: ${message}` : message)
        process.exitCode = 1
      }
    }

    let nextIndex = 0
    const workers = Array.from({length: concurrency}, async () => {
      while (nextIndex < urls.length && !controller.signal.aborted) {
        const index = nextIndex++
        await processItem(index, urls[index]!)
      }
    })
    await Promise.all(workers)

    if (jsonMode) {
      log(
        JSON.stringify(
          {
            ok: failedCount === 0 && !controller.signal.aborted,
            items: jsonItems.filter((item): item is JsonBatchItem => Boolean(item)),
          },
          null,
          2,
        ),
      )
    }
    if (activeNotify && !opts?.dryRun && !controller.signal.aborted && (completedCount > 0 || failedCount > 0)) {
      const body =
        failedCount > 0
          ? `${completedCount} succeeded, ${failedCount} failed`
          : completedCount === 1 && lastSavedFile
            ? `Saved ${path.basename(lastSavedFile)}`
            : `Finished ${completedCount} item${completedCount === 1 ? '' : 's'}`
      _sendNotification({title: 'snag', body})
    }
  } finally {
    finishInline()
    process.off('SIGINT', cancel)
    if (controller.signal.aborted) process.exitCode = 130
  }
}
