import {execFileSync} from 'node:child_process'
import fs from 'node:fs/promises'
import {formatEta} from './format.js'
import {addToHistory} from './history.js'
import {localFile} from './local.js'
import {exportGif, extractAudio, type OptimizeOptions, optimize, type Preset} from './optimize.js'
import {directChoice, type preferences} from './options.js'
import {isProbablyUrl} from './platforms.js'
import type {Conversion} from './quicktime.js'
import {downloadAll, ensureYtDlp, findFfmpeg, getCachedCommandOutput} from './ytdlp.js'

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
  subs?: boolean | string
  sponsorBlock?: boolean | string
  embedMeta?: boolean
  limitRate?: string
  template?: string
  start?: number
  end?: number
  keepOriginal?: boolean
  concurrency?: number
}

export type BatchDeps = {
  findFfmpeg?: typeof findFfmpeg
  ensureYtDlp?: typeof ensureYtDlp
  downloadAll?: typeof downloadAll
  optimize?: typeof optimize
  exportGif?: typeof exportGif
  extractAudio?: typeof extractAudio
  addToHistory?: typeof addToHistory
  localFile?: typeof localFile
  rm?: typeof fs.rm
  log?: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
}

export async function batch(
  urls: string[],
  options: ReturnType<typeof preferences>,
  opts?: BatchOptions,
  deps: BatchDeps = {},
) {
  const _findFfmpeg = deps.findFfmpeg ?? findFfmpeg
  const _ensureYtDlp = deps.ensureYtDlp ?? ensureYtDlp
  const _downloadAll = deps.downloadAll ?? downloadAll
  const _optimize = deps.optimize ?? optimize
  const _exportGif = deps.exportGif ?? exportGif
  const _extractAudio = deps.extractAudio ?? extractAudio
  const _addToHistory = deps.addToHistory ?? addToHistory
  const _localFile = deps.localFile ?? localFile
  const _rm = deps.rm ?? fs.rm
  const log = deps.log ?? console.log
  const error = deps.error ?? console.error

  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  const concurrency = Math.max(1, Math.min(opts?.concurrency ?? 1, urls.length || 1))
  const parallel = concurrency > 1
  const inlineProgress = concurrency === 1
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
      ytdlpPromise ??= _ensureYtDlp(error, controller.signal)
      return ytdlpPromise
    }
    const ffmpegLocation = await _findFfmpeg()
    if (!ffmpegLocation) throw new Error('Missing FFmpeg')
    const choice = directChoice(opts?.optimize ? {...options, format: 'original', height: 0} : options)
    const optSettings: OptimizeOptions = opts?.optimizeOptions ?? {output: options.output, height: 0}
    const localPreset: Preset = opts?.optimize ?? options.preset ?? 'balanced'

    const processItem = async (index: number, url: string) => {
      if (controller.signal.aborted) return
      const remote = isProbablyUrl(url)
      const label = !remote ? localPreset : (opts?.optimize ?? choice.label)
      const itemTag = `[${index + 1}/${urls.length}]`
      const itemContext = `${itemTag} ${url}`
      let lastParallelBucket = -1
      let lastParallelPhase = ''
      const reportParallelProgress = (phase: string, pct: number, detail?: string) => {
        if (!parallel) return
        const bucket = Math.floor(pct / 25)
        if (phase === lastParallelPhase && bucket <= lastParallelBucket) return
        if (bucket === 0 && lastParallelPhase === phase) return
        lastParallelPhase = phase
        lastParallelBucket = bucket
        if (bucket > 0 && bucket < 4) {
          error(`${itemTag} ${phase} ${bucket * 25}%${detail ? ` (${detail})` : ''}`)
        }
      }
      error(`${itemTag} ${label}${remote && opts?.playlist ? ' · playlist' : ''}${parallel ? ` · ${url}` : ''}`)
      try {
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
                playlist: opts?.playlist,
                subs: opts?.subs,
                sponsorBlock: opts?.sponsorBlock ?? options.sponsorBlock,
                embedMeta: opts?.embedMeta ?? options.embedMeta,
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
        if (remote) _addToHistory(url)
        for (const file of files) {
          if (opts?.gif) {
            const gifResult = await _exportGif(
              file,
              ffmpegLocation,
              {
                output: options.output,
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
            error(parallel ? `${itemContext}: ${gifResult.summary}` : gifResult.summary)
            log(gifResult.filepath)
            continue
          }
          if (!remote && !opts?.optimize && options.format === 'audio') {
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
            error(parallel ? `${itemContext}: ${audioResult.summary}` : audioResult.summary)
            log(audioResult.filepath)
            continue
          }
          if (!opts?.optimize && remote) {
            log(file)
            continue
          }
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
          error(parallel ? `${itemContext}: ${result.summary}` : result.summary)
          log(result.filepath)
        }
      } catch (err) {
        finishInline()
        const message = err instanceof Error ? err.message : String(err)
        error(parallel ? `${itemContext}: ${message}` : message)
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
  } finally {
    finishInline()
    process.off('SIGINT', cancel)
    if (controller.signal.aborted) process.exitCode = 130
  }
}
