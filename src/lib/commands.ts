import {execFileSync} from 'node:child_process'
import {ensureYtDlp, findFfmpeg, download} from './ytdlp.js'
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
    console.log('VideoToolbox encoder listed:', encoders.includes('h264_videotoolbox'))
  }
}

export async function batch(urls: string[], options: ReturnType<typeof preferences>) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  try {
    const ytdlp = await ensureYtDlp(console.error, controller.signal)
    const ffmpegLocation = await findFfmpeg()
    if (!ffmpegLocation) throw new Error('Missing FFmpeg')
    const choice = directChoice(options)
    for (const [index, url] of urls.entries()) {
      if (controller.signal.aborted) break
      console.error(`[${index + 1}/${urls.length}] ${choice.label}`)
      try {
        const file = await download({url, choice, ytdlp, ffmpegLocation, outDir: options.output}, {
          onProgress: p => {
            if (process.stderr.isTTY && p.totalBytes)
              process.stderr.write(`\rDownloading ${Math.round(100 * p.downloadedBytes / p.totalBytes)}%   `)
          },
          onProcessing: p => {
            if (p) console.error(`\r${Math.round(p.fraction * 100)}% ${conversionLabel(p)}`)
          },
        }, controller.signal)
        if (process.stderr.isTTY) console.error()
        console.log(file)
        addToHistory(url)
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
      }
    }
  } finally {
    process.off('SIGINT', cancel)
    if (controller.signal.aborted) process.exitCode = 130
  }
}
