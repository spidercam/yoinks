import {execFile, spawn, type ChildProcess} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {promisify} from 'node:util'
import {publish} from './files.js'

export type VideoStreamInfo = {
  codec: string
  tag?: string
  pixFmt?: string
}

export type AudioStreamInfo = {
  codec: string
}

export type MediaStreams = {
  video?: VideoStreamInfo
  audio?: AudioStreamInfo
  subtitle?: boolean
}

export type QuickTimePlan = {
  action: 'none' | 'remux' | 'transcode'
  targetPath: string
  ffmpegArgs: string[]
}

const QT_H264_PIX_FMTS = new Set(['yuv420p', 'yuvj420p'])
const QT_HEVC_PIX_FMTS = new Set(['yuv420p', 'yuv420p10le'])
const QT_AUDIO_CODECS = new Set(['aac', 'alac', 'mp3'])

const activeFfmpegChildren = new Set<ChildProcess>()
process.on('exit', () => {
  for (const child of activeFfmpegChildren) child.kill('SIGTERM')
})

export function isTenBit(pixFmt?: string): boolean {
  return Boolean(pixFmt && /10(?:le|be)?$/.test(pixFmt))
}

/**
 * Parse a timestamp like `45`, `1:30`, `0:01:30.5`, or `90.25` into seconds.
 */
export function parseTimestamp(input: string): number | undefined {
  const trimmed = input.trim()
  if (!trimmed) return undefined
  const parts = trimmed.split(':')
  if (parts.length > 3) return undefined
  if (parts.length === 1) {
    if (!/^\d+(?:\.\d+)?$/.test(parts[0]!)) return undefined
    const seconds = Number(parts[0])
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
  }
  const [first, second, third] = parts
  if (parts.length === 2) {
    if (!/^\d+$/.test(first!) || !/^\d{1,2}(?:\.\d+)?$/.test(second!)) return undefined
    const minutes = Number(first)
    const seconds = Number(second)
    if (seconds >= 60) return undefined
    return minutes * 60 + seconds
  }
  if (!/^\d+$/.test(first!) || !/^\d{1,2}$/.test(second!) || !/^\d{1,2}(?:\.\d+)?$/.test(third!)) return undefined
  const hours = Number(first)
  const minutes = Number(second)
  const seconds = Number(third)
  if (minutes >= 60 || seconds >= 60) return undefined
  return hours * 3600 + minutes * 60 + seconds
}

export function formatTimestamp(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const secStr = Number.isInteger(s) ? String(s).padStart(2, '0') : s.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
  const secPadded = s < 10 && !secStr.startsWith('0') ? `0${secStr}` : secStr
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${secPadded}`
}

/**
 * Split a string by top-level commas, ignoring commas inside parentheses.
 */
function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '(') depth++
    else if (ch === ')' && depth > 0) depth--
    else if (ch === ',' && depth === 0) {
      parts.push(input.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(input.slice(start).trim())
  return parts
}

/**
 * Parse video and audio stream metadata from `ffmpeg -i <file>` stderr output.
 * Using `ffmpeg -i` avoids needing `ffprobe`, which `ffmpeg-static` does not bundle.
 */
export function parseFfmpegStreams(stderr: string): MediaStreams {
  const result: MediaStreams = {}

  for (const rawLine of stderr.split('\n')) {
    const line = rawLine.trim()
    if (!line.startsWith('Stream #')) continue
    if (line.includes('(attached pic)')) continue

    const videoMatch = /Stream #\d+:\d+[^:]*:\s*Video:\s*(.+)$/i.exec(line)
    if (videoMatch && !result.video) {
      const fields = splitTopLevelCommas(videoMatch[1]!)
      const codecField = fields[0] ?? ''
      const codec = /^([a-z0-9_]+)/i.exec(codecField)?.[1]?.toLowerCase()
      const tag = /\(([a-z0-9_]{4})\s*\/\s*0x[0-9a-f]+\)/i.exec(codecField)?.[1]?.toLowerCase()
      const pixField = fields[1] ?? ''
      const pixFmt = /^([a-z0-9_]+)/i.exec(pixField)?.[1]?.toLowerCase()
      if (codec) {
        result.video = {codec, tag, pixFmt}
      }
      continue
    }

    const audioMatch = /Stream #\d+:\d+[^:]*:\s*Audio:\s*([a-z0-9_]+)/i.exec(line)
    if (audioMatch && !result.audio) {
      result.audio = {codec: audioMatch[1]!.toLowerCase()}
      continue
    }

    if (/Stream #\d+:\d+[^:]*:\s*Subtitle:/i.test(line)) {
      result.subtitle = true
    }
  }

  return result
}

function toMp4Path(filepath: string): string {
  const ext = path.extname(filepath)
  if (ext.toLowerCase() === '.mp4') return filepath
  return ext ? `${filepath.slice(0, -ext.length)}.mp4` : `${filepath}.mp4`
}

/**
 * Decide whether a downloaded video needs transcoding, remuxing, or no work
 * to play reliably in QuickTime Player as an MP4.
 */
export function planQuickTimeConversion(
  filepath: string,
  streams: MediaStreams,
  opts?: {preserveSubs?: boolean},
): QuickTimePlan {
  const targetPath = toMp4Path(filepath)
  const isMp4 = path.extname(filepath).toLowerCase() === '.mp4'

  const video = streams.video
  const audio = streams.audio

  const isCompatibleH264 = video?.codec === 'h264' && Boolean(video.pixFmt && QT_H264_PIX_FMTS.has(video.pixFmt))
  const isCompatibleHevc = video?.codec === 'hevc' && Boolean(video.pixFmt && QT_HEVC_PIX_FMTS.has(video.pixFmt))

  const videoNeedsTranscode = Boolean(video) && !isCompatibleH264 && !isCompatibleHevc
  const hevcNeedsTagFix = isCompatibleHevc && video?.tag !== 'hvc1'
  const h264NeedsTagFix = isCompatibleH264 && Boolean(video?.tag && video.tag !== 'avc1')

  const audioNeedsTranscode = Boolean(audio) && !QT_AUDIO_CODECS.has(audio!.codec)

  if (!videoNeedsTranscode && !audioNeedsTranscode && isMp4 && !hevcNeedsTagFix && !h264NeedsTagFix) {
    return {action: 'none', targetPath, ffmpegArgs: []}
  }

  const ffmpegArgs: string[] = ['-map', '0:V:0', '-map', '0:a:0?']
  const keepSubs = Boolean(opts?.preserveSubs && streams.subtitle)
  if (keepSubs) ffmpegArgs.push('-map', '0:s?')

  if (videoNeedsTranscode) {
    ffmpegArgs.push(
      '-c:v',
      'libx264',
      '-profile:v',
      'high',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '18',
      '-preset',
      'medium',
      '-vf',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-tag:v',
      'avc1',
    )
  } else if (isCompatibleHevc) {
    ffmpegArgs.push('-c:v', 'copy', '-tag:v', 'hvc1')
  } else if (video) {
    ffmpegArgs.push('-c:v', 'copy', '-tag:v', 'avc1')
  }

  if (audio) {
    if (audioNeedsTranscode) {
      ffmpegArgs.push('-c:a', 'aac', '-b:a', '192k')
    } else {
      ffmpegArgs.push('-c:a', 'copy')
    }
  }

  if (keepSubs) {
    ffmpegArgs.push('-c:s', 'mov_text')
  }

  ffmpegArgs.push('-map_chapters', '0', '-movflags', '+faststart')

  return {
    action: videoNeedsTranscode || audioNeedsTranscode ? 'transcode' : 'remux',
    targetPath,
    ffmpegArgs,
  }
}

export async function inspectStreams(
  ffmpegCmd: string,
  filepath: string,
  signal?: AbortSignal,
  onDuration?: (seconds: number) => void,
): Promise<MediaStreams> {
  const stderr = await new Promise<string>((resolve, reject) => {
    const child = spawn(ffmpegCmd, ['-hide_banner', '-i', filepath], {signal})
    activeFfmpegChildren.add(child)
    let err = ''
    child.stderr.on('data', chunk => (err += chunk.toString()))
    child.on('error', error => {
      activeFfmpegChildren.delete(child)
      reject(error)
    })
    child.on('close', () => {
      activeFfmpegChildren.delete(child)
      if (signal?.aborted) {
        reject(new Error('Download cancelled.'))
        return
      }
      resolve(err)
    })
  })
  const duration = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr)
  if (duration) onDuration?.(+duration[1]! * 3600 + +duration[2]! * 60 + +duration[3]!)
  const streams = parseFfmpegStreams(stderr)
  if (!streams.video) throw new Error('No readable video stream. The file may be corrupt.')
  return streams
}

export type Conversion = {fraction: number; speed: number; eta: number}

export async function validateVideo(cmd: string, file: string, signal?: AbortSignal) {
  // A readable header alone doesn't guarantee that any frame can be decoded.
  await promisify(execFile)(
    cmd,
    ['-v', 'error', '-xerror', '-abort_on', 'empty_output', '-i', file, '-map', '0:V:0', '-frames:v', '1', '-f', 'null', '-'],
    {signal},
  )
}

type ConversionOptions = {
  onProcessing?: (progress?: Conversion) => void
  onSpawn?: (child: ChildProcess | undefined) => void
  signal?: AbortSignal
  inputArgs?: string[]
  preserveSubs?: boolean
}

export async function runFfmpegPass(
  ffmpegCmd: string,
  filepath: string,
  outPath: string,
  duration: number,
  args: string[],
  opts?: ConversionOptions,
) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      ffmpegCmd,
      [
        '-nostdin',
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-progress',
        'pipe:1',
        ...(opts?.inputArgs ?? []),
        '-i',
        filepath,
        ...args,
        outPath,
      ],
      {signal: opts?.signal},
    )
    activeFfmpegChildren.add(child)
    opts?.onSpawn?.(child)
    let elapsed = 0
    createInterface({input: child.stdout}).on('line', line => {
      const [key, value] = line.split('=')
      if (key === 'out_time_us') elapsed = Number(value) / 1e6
      if (key !== 'speed' || !duration || !Number.isFinite(elapsed)) return
      const speed = Number.parseFloat(value ?? '')
      if (speed > 0)
        opts?.onProcessing?.({
          fraction: Math.max(0, Math.min(1, elapsed / duration)),
          speed,
          eta: Math.round(Math.max(0, duration - elapsed) / speed),
        })
    })

    let stderr = ''
    child.stderr.on('data', chunk => (stderr += chunk))
    child.on('error', error => {
      activeFfmpegChildren.delete(child)
      opts?.onSpawn?.(undefined)
      reject(error)
    })
    child.on('close', code => {
      activeFfmpegChildren.delete(child)
      opts?.onSpawn?.(undefined)
      if (opts?.signal?.aborted) {
        reject(new Error('Download cancelled.'))
        return
      }
      if (code === 0) {
        resolve()
      } else {
        const detail = stderr.trim().split('\n').at(-1)
        reject(new Error(detail || `ffmpeg failed with exit code ${code}.`))
      }
    })
  })
}

export async function convertVideo(
  ffmpegCmd: string,
  filepath: string,
  tempPath: string,
  duration: number,
  argsForVideo: string[],
  hardwareQuality: string,
  opts?: ConversionOptions,
) {
  const convert = async (args: string[]) => {
    await runFfmpegPass(ffmpegCmd, filepath, tempPath, duration, args, opts)
    await validateVideo(ffmpegCmd, tempPath, opts?.signal)
  }

  const h264Index = argsForVideo.indexOf('libx264')
  const hevcIndex = argsForVideo.indexOf('libx265')
  const encoder = h264Index >= 0 ? h264Index : hevcIndex
  const vfIndex = argsForVideo.indexOf('-vf')
  if (process.platform === 'darwin' && encoder >= 0 && vfIndex > encoder) {
    const hardware = [...argsForVideo]
    const isHevc = argsForVideo[encoder] === 'libx265'
    const vtEncoder = isHevc ? 'hevc_videotoolbox' : 'h264_videotoolbox'
    const pixFmtIndex = argsForVideo.indexOf('-pix_fmt')
    const pixFmt = pixFmtIndex >= 0 ? argsForVideo[pixFmtIndex + 1] : 'yuv420p'
    const vtArgs = [
      vtEncoder,
      '-allow_sw',
      '0',
      '-q:v',
      hardwareQuality,
      ...(isHevc && isTenBit(pixFmt) ? ['-profile:v', 'main10', '-pix_fmt', 'p010le'] : ['-pix_fmt', 'yuv420p']),
    ]
    hardware.splice(encoder, vfIndex - encoder, ...vtArgs)
    try {
      await convert(hardware)
    } catch {
      opts?.signal?.throwIfAborted()
      await convert(argsForVideo)
    }
  } else {
    await convert(argsForVideo)
  }
}

export async function ensureQuickTimeCompatible(
  filepath: string,
  ffmpegCmd: string | undefined,
  opts?: ConversionOptions,
): Promise<string> {
  if (!ffmpegCmd) {
    throw new Error('ffmpeg is required to produce a QuickTime-compatible MP4.')
  }

  let duration = 0
  const streams = await inspectStreams(ffmpegCmd, filepath, opts?.signal, seconds => {
    duration = seconds
  })
  const plan = planQuickTimeConversion(filepath, streams, {preserveSubs: opts?.preserveSubs})

  if (plan.action === 'none') {
    await validateVideo(ffmpegCmd, filepath, opts?.signal)
    return filepath
  }

  opts?.onProcessing?.()

  const dir = path.dirname(plan.targetPath)
  const stem = path.basename(plan.targetPath, '.mp4')
  const tempPath = path.join(dir, `.${stem}.yoinks-qt-${process.pid}-${Date.now()}.mp4`)

  try {
    await convertVideo(ffmpegCmd, filepath, tempPath, duration, plan.ffmpegArgs, '65', opts)
    opts?.signal?.throwIfAborted()
    if (plan.targetPath === filepath) {
      await fs.rename(tempPath, filepath)
      return filepath
    }
    const saved = await publish(tempPath, plan.targetPath)
    await fs.rm(filepath)
    return saved
  } finally {
    await fs.rm(tempPath, {force: true}).catch(() => {})
  }
}
