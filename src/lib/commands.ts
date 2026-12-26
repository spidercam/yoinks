import {optimize, type OptimizeOptions, type Preset} from './optimize.js'
import {isProbablyUrl} from './platforms.js'
import {localFile} from './local.js'
import {execFileSync} from 'node:child_process'
import {downloadAll, ensureYtDlp, findFfmpeg} from './ytdlp.js'
import {directChoice, type preferences} from './options.js'
import {addToHistory} from './history.js'
import {formatEta} from './format.js'
import type {Conversion} from './quicktime.js'

export function conversionLabel(p: Conversion) {
  return `converting · ${p.speed.toFixed(1)}×` + (p.eta ? ` · ${formatEta(p.eta)} left` : '')
}

export async function doctor() {
  console.log('Node', process.version, process.execPath)
  console.log('CLI', process.argv[1])
  const ffmpeg = await findFfmpeg()
  const ytdlp = await ensureYtDlp(console.error)
  console.log(ytdlp, execFileSync(ytdlp, ['--version'], {encoding: 'utf8'}).trim())
  if (!ffmpeg) throw new Error('Missing FFmpeg')
  console.log(ffmpeg, execFileSync(ffmpeg, ['-version'], {encoding: 'utf8'}).split('\n')[0])
  if (process.platform === 'darwin') {
    const encoders = execFileSync(ffmpeg, ['-hide_banner', '-encoders'], {encoding: 'utf8'})
    console.log('VideoToolbox H.264 encoder listed:', encoders.includes('h264_videotoolbox'))
    console.log('VideoToolbox HEVC encoder listed:', encoders.includes('hevc_videotoolbox'))
  }
}

export async function batch(
  urls: string[],
  options: ReturnType<typeof preferences>,
  opts?: {playlist?: boolean; optimize?: Preset; optimizeOptions?: OptimizeOptions},
) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  let wroteInline = false
  const writeInline = (text: string) => {
    if (!process.stderr.isTTY) return
    process.stderr.write(`\r${text}\x1b[K`)
    wroteInline = true
  }
  const finishInline = () => {
    if (!wroteInline) return
    process.stderr.write('\n')
    wroteInline = false
  }
  try {
    let ytdlp = ''
    const ffmpegLocation = await findFfmpeg()
    if (!ffmpegLocation) throw new Error('Missing FFmpeg')
    const choice = directChoice(opts?.optimize ? {...options, format: 'original', height: 0} : options)
    const optSettings: OptimizeOptions = opts?.optimizeOptions ?? {output: options.output, height: 0}
    const localPreset: Preset = opts?.optimize ?? options.preset ?? 'balanced'
    for (const [index, url] of urls.entries()) {
      if (controller.signal.aborted) break
      const remote = isProbablyUrl(url)
      const label = !remote ? localPreset : (opts?.optimize ?? choice.label)
      console.error(`[${index + 1}/${urls.length}] ${label}${remote && opts?.playlist ? ' · playlist' : ''}`)
      try {
        if (remote) ytdlp ||= await ensureYtDlp(console.error, controller.signal)
        const files = !remote ? [localFile(url) ?? url] : await downloadAll(
          {
            url,
            choice,
            ytdlp,
            ffmpegLocation,
            outDir: options.output,
            cookies: options.cookies,
            playlist: opts?.playlist,
          },
          {
            onProgress: p => {
              if (p.totalBytes) {
                writeInline(`Downloading ${Math.round((100 * p.downloadedBytes) / p.totalBytes)}%`)
              }
            },
            onProcessing: p => {
              if (p) writeInline(`${Math.round(p.fraction * 100)}% ${conversionLabel(p)}`)
            },
          },
          controller.signal,
        )
        finishInline()
        if (remote) addToHistory(url)
        for (const file of files) {
          if (!opts?.optimize && remote) {
            console.log(file)
            continue
          }
          const result = await optimize(file, ffmpegLocation, localPreset, optSettings, controller.signal,
            p => writeInline(p ? `${Math.round(p.fraction * 100)}% ${conversionLabel(p)}` : 'Optimizing…'))
          finishInline()
          console.error(result.summary)
          console.log(result.filepath)
        }
      } catch (error) {
        finishInline()
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
      }
    }
  } finally {
    finishInline()
    process.off('SIGINT', cancel)
    if (controller.signal.aborted) process.exitCode = 130
  }
}
