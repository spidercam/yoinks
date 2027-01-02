import fs from 'node:fs/promises'
import path from 'node:path'
import type {AudioFormat} from './args.js'
import {publish} from './files.js'
import {formatBytes} from './format.js'
import {
  buildVideoEncodeArgs,
  type Conversion,
  convertVideo,
  inspectStreams,
  isTenBit,
  runFfmpegPass,
  type VideoEncodeSpec,
  validateVideo,
} from './quicktime.js'

export const presets = {
  balanced: {label: 'Balanced · everyday use', crf: '24', hevcCrf: '28', quality: '50', hevcQuality: '55', audio: 128},
  light: {label: 'Light · higher quality', crf: '20', hevcCrf: '24', quality: '62', hevcQuality: '65', audio: 160},
  maximum: {label: 'Maximum · smallest size', crf: '30', hevcCrf: '34', quality: '35', hevcQuality: '40', audio: 96},
}
export type Preset = keyof typeof presets

export type OptimizeOptions = {
  output: string
  height: number
  hevc?: boolean
  maxSize?: number
  fps?: number
  mute?: boolean
  start?: number
  end?: number
  subs?: boolean
}

const SIZE_UNITS: Record<string, number> = {
  '': 1,
  b: 1,
  k: 1024,
  kb: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
}

export function escapeX265ParamValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll(':', '\\:')
}

export function parseByteSize(input: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|k|mb|m|gb|g)?$/i.exec(input.trim())
  if (!match) return undefined
  const value = Number(match[1])
  const unit = SIZE_UNITS[(match[2] ?? '').toLowerCase()]
  if (!Number.isFinite(value) || value <= 0 || !unit) return undefined
  const bytes = Math.round(value * unit)
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined
}

export async function optimize(
  input: string,
  ffmpeg: string,
  preset: Preset,
  options: OptimizeOptions,
  signal: AbortSignal,
  onProcessing: (progress?: Conversion) => void,
) {
  const source = path.resolve(input)
  const stat = await fs.stat(source)
  if (!stat.isFile()) throw new Error(`Expected a video file: ${source}`)

  const isTrimmed = options.start !== undefined || options.end !== undefined
  const transformsVideo = Boolean(options.height || options.hevc || isTrimmed || options.fps || options.mute)
  if (options.maxSize && stat.size <= options.maxSize && !transformsVideo) {
    return {
      filepath: source,
      summary: `${formatBytes(stat.size)} · already under ${formatBytes(options.maxSize)} · kept original only`,
    }
  }

  onProcessing()
  let fullDuration = 0
  const streams = await inspectStreams(ffmpeg, source, signal, seconds => {
    fullDuration = seconds
  })

  const start = options.start ?? 0
  const end = options.end !== undefined ? Math.min(options.end, fullDuration || options.end) : fullDuration
  const duration = isTrimmed ? Math.max(0, end - start) : fullDuration
  if (isTrimmed && fullDuration > 0 && start >= fullDuration) {
    throw new Error(`--start (${start}s) is past the end of the video (${fullDuration.toFixed(1)}s).`)
  }
  const inputArgs: string[] = []
  if (options.start !== undefined) inputArgs.push('-ss', String(options.start))
  if (options.end !== undefined) inputArgs.push('-to', String(options.end))

  const config = presets[preset]
  const hevc = Boolean(options.hevc)
  const mute = Boolean(options.mute)
  const pixFmt = hevc && isTenBit(streams.video?.pixFmt) ? 'yuv420p10le' : 'yuv420p'
  const height = options.height ? `min(ih,${options.height})` : 'ih'
  const scaleFilter = `scale=-2:'trunc(${height}/2)*2'`
  const videoFilter = options.fps ? `${scaleFilter},fps=${options.fps}` : scaleFilter
  const keepSubs = Boolean(options.subs && streams.subtitle)
  const subArgs = keepSubs ? ['-map', '0:s?', '-c:s', 'mov_text'] : []

  await fs.mkdir(options.output, {recursive: true})
  const staging = await fs.mkdtemp(path.join(options.output, '.snag-'))
  const temp = path.join(staging, 'output.mp4')
  try {
    if (options.maxSize) {
      if (!duration || duration <= 0) throw new Error('Cannot target file size without a readable video duration.')
      // Leave 6% headroom for MP4 container overhead and rate-control variance.
      const totalBps = Math.floor((options.maxSize * 8 * 0.94) / duration)
      let audioKbps = !mute && streams.audio ? config.audio : 0
      if (audioKbps > 0 && audioKbps * 1000 > totalBps * 0.25) {
        audioKbps = Math.max(32, Math.floor((totalBps * 0.2) / 1000))
      }
      const videoBps = totalBps - audioKbps * 1000
      if (videoBps < 32_000) {
        throw new Error(`Target size ${formatBytes(options.maxSize)} is too small for this video duration.`)
      }
      let encodedWithHardware = false
      if (process.platform === 'darwin') {
        const hwMaxrate = Math.round(videoBps * 1.5)
        const hwBufsize = videoBps * 2
        const hwArgs = [
          '-map',
          '0:V:0',
          '-c:v',
          hevc ? 'hevc_videotoolbox' : 'h264_videotoolbox',
          '-allow_sw',
          '0',
          '-b:v',
          String(videoBps),
          '-maxrate',
          String(hwMaxrate),
          '-bufsize',
          String(hwBufsize),
          ...(hevc && isTenBit(pixFmt) ? ['-profile:v', 'main10', '-pix_fmt', 'p010le'] : ['-pix_fmt', 'yuv420p']),
          '-vf',
          videoFilter,
          ...(hevc ? ['-tag:v', 'hvc1'] : []),
          ...(audioKbps > 0 ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', `${audioKbps}k`] : ['-an']),
          ...subArgs,
          '-map_chapters',
          '0',
          '-movflags',
          '+faststart',
        ]
        try {
          await runFfmpegPass(ffmpeg, source, temp, duration, hwArgs, {
            signal,
            inputArgs,
            onProcessing,
          })
          const hwStat = await fs.stat(temp)
          if (hwStat.size <= options.maxSize) {
            encodedWithHardware = true
          }
        } catch {
          signal.throwIfAborted()
          // Fall back to 2-pass software encoding below.
        }
      }
      if (!encodedWithHardware) {
        const encode = async (targetVideoBps: number) => {
          const maxrate = Math.round(targetVideoBps * 1.5)
          const bufsize = targetVideoBps * 2
          const nullOut = process.platform === 'win32' ? 'NUL' : '/dev/null'
          const passLog = path.join(staging, 'ffmpeg2pass')
          const escapedPassLog = escapeX265ParamValue(`${passLog}.log`)
          const codec = hevc ? 'libx265' : 'libx264'
          const baseVideo = [
            '-map',
            '0:V:0',
            '-c:v',
            codec,
            '-b:v',
            String(targetVideoBps),
            '-maxrate',
            String(maxrate),
            '-bufsize',
            String(bufsize),
            '-preset',
            'medium',
            '-pix_fmt',
            pixFmt,
            '-vf',
            videoFilter,
            ...(hevc ? ['-tag:v', 'hvc1'] : []),
          ]
          const pass1Args = [
            ...baseVideo,
            ...(hevc
              ? ['-x265-params', `pass=1:stats=${escapedPassLog}:log-level=error`]
              : ['-pass', '1', '-passlogfile', passLog]),
            '-an',
            '-f',
            'null',
          ]
          const pass2Args = [
            ...baseVideo,
            ...(hevc
              ? ['-x265-params', `pass=2:stats=${escapedPassLog}:log-level=error`]
              : ['-pass', '2', '-passlogfile', passLog]),
            ...(audioKbps > 0 ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', `${audioKbps}k`] : ['-an']),
            ...subArgs,
            '-map_chapters',
            '0',
            '-movflags',
            '+faststart',
          ]
          await runFfmpegPass(ffmpeg, source, nullOut, duration, pass1Args, {
            signal,
            inputArgs,
            onProcessing: p =>
              onProcessing(
                p
                  ? {
                      fraction: p.fraction * 0.5,
                      speed: p.speed,
                      eta: Math.round(p.eta + duration / p.speed),
                    }
                  : undefined,
              ),
          })
          await runFfmpegPass(ffmpeg, source, temp, duration, pass2Args, {
            signal,
            inputArgs,
            onProcessing: p =>
              onProcessing(
                p
                  ? {
                      fraction: 0.5 + p.fraction * 0.5,
                      speed: p.speed,
                      eta: p.eta,
                    }
                  : undefined,
              ),
          })
        }
        await encode(videoBps)
        const encoded = await fs.stat(temp)
        if (encoded.size > options.maxSize) {
          // Subtract the measured excess from the video budget, keeping audio fixed.
          const excessBps = Math.ceil(((encoded.size - options.maxSize) * 8) / duration)
          const retryBps = Math.max(32_000, Math.floor((videoBps - excessBps) * 0.95))
          if (retryBps < videoBps) {
            signal.throwIfAborted()
            onProcessing()
            await encode(retryBps)
          }
        }
      }
    } else {
      const spec: VideoEncodeSpec = {
        codec: hevc ? 'hevc' : 'h264',
        crf: hevc ? config.hevcCrf : config.crf,
        hardwareQuality: hevc ? config.hevcQuality : config.quality,
        preset: 'medium',
        pixFmt,
        x265Params: hevc ? 'log-level=error' : undefined,
        vf: videoFilter,
        tag: hevc ? 'hvc1' : undefined,
        prefixArgs: mute ? ['-map', '0:V:0'] : ['-map', '0:V:0', '-map', '0:a:0?'],
        suffixArgs: [
          ...(mute ? ['-an'] : ['-c:a', 'aac', '-b:a', `${config.audio}k`]),
          ...subArgs,
          '-map_chapters',
          '0',
          '-movflags',
          '+faststart',
        ],
      }
      await convertVideo(
        ffmpeg,
        source,
        temp,
        duration,
        buildVideoEncodeArgs(spec, 'software'),
        buildVideoEncodeArgs(spec, 'hardware'),
        {
          signal,
          inputArgs,
          onProcessing,
        },
      )
    }
    const {size} = await fs.stat(temp)
    signal.throwIfAborted()
    const sizes = `${formatBytes(stat.size)} → ${formatBytes(size)}`
    if (
      !isTrimmed &&
      !options.mute &&
      !options.fps &&
      size >= stat.size &&
      (!options.maxSize || stat.size <= options.maxSize)
    ) {
      return {filepath: source, summary: `${sizes} · 0% saved · kept original only`}
    }
    if (options.maxSize && size > options.maxSize) {
      throw new Error(
        `Encoded video exceeds --max-size (${size} > ${options.maxSize} bytes). Try a larger limit or lower resolution.`,
      )
    }
    if (options.maxSize) await validateVideo(ffmpeg, temp, signal)
    signal.throwIfAborted()
    const filepath = await publish(temp, path.join(options.output, `${path.parse(source).name}.optimized.mp4`))
    const saved = ((100 * (stat.size - size)) / stat.size).toFixed(1)
    return {filepath, summary: isTrimmed ? `${sizes} · trimmed` : `${sizes} · ${saved}% saved`}
  } finally {
    await fs.rm(staging, {recursive: true, force: true})
  }
}

export type GifOptions = {
  output: string
  width?: number
  fps?: number
  start?: number
  end?: number
}

/**
 * Export a video (or trimmed clip) as a high-quality animated GIF using a
 * 2-pass FFmpeg palettegen/paletteuse pipeline.
 */
export async function exportGif(
  input: string,
  ffmpeg: string,
  options: GifOptions,
  signal: AbortSignal,
  onProcessing: (progress?: Conversion) => void,
) {
  const source = path.resolve(input)
  const stat = await fs.stat(source)
  if (!stat.isFile()) throw new Error(`Expected a video file: ${source}`)

  onProcessing()
  let fullDuration = 0
  await inspectStreams(ffmpeg, source, signal, seconds => {
    fullDuration = seconds
  })

  const start = options.start ?? 0
  const end = options.end !== undefined ? Math.min(options.end, fullDuration || options.end) : fullDuration
  const isTrimmed = options.start !== undefined || options.end !== undefined
  const duration = isTrimmed ? Math.max(0, end - start) : fullDuration
  if (isTrimmed && fullDuration > 0 && start >= fullDuration) {
    throw new Error(`--start (${start}s) is past the end of the video (${fullDuration.toFixed(1)}s).`)
  }
  const inputArgs: string[] = []
  if (options.start !== undefined) inputArgs.push('-ss', String(options.start))
  if (options.end !== undefined) inputArgs.push('-to', String(options.end))

  const fps = Math.max(1, Math.min(30, options.fps ?? 15))
  const width = Math.max(64, Math.min(1920, options.width ?? 480))
  const vf = `fps=${fps},scale=min(iw\\,${width}):-1:flags=lanczos`

  await fs.mkdir(options.output, {recursive: true})
  const staging = await fs.mkdtemp(path.join(options.output, '.snag-gif-'))
  const palette = path.join(staging, 'palette.png')
  const temp = path.join(staging, 'output.gif')
  try {
    await runFfmpegPass(
      ffmpeg,
      source,
      palette,
      duration,
      ['-vf', `${vf},palettegen=stats_mode=diff`, '-frames:v', '1'],
      {
        signal,
        inputArgs,
        onProcessing: p =>
          onProcessing(
            p
              ? {
                  fraction: p.fraction * 0.4,
                  speed: p.speed,
                  eta: p.eta,
                }
              : undefined,
          ),
      },
    )
    await runFfmpegPass(
      ffmpeg,
      source,
      temp,
      duration,
      ['-i', palette, '-lavfi', `${vf} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=3`, '-loop', '0'],
      {
        signal,
        inputArgs,
        onProcessing: p =>
          onProcessing(
            p
              ? {
                  fraction: 0.4 + p.fraction * 0.6,
                  speed: p.speed,
                  eta: p.eta,
                }
              : undefined,
          ),
      },
    )
    const {size} = await fs.stat(temp)
    signal.throwIfAborted()
    const filepath = await publish(temp, path.join(options.output, `${path.parse(source).name}.gif`))
    return {filepath, summary: `${formatBytes(size)} · ${fps}fps GIF${isTrimmed ? ' · trimmed' : ''}`}
  } finally {
    await fs.rm(staging, {recursive: true, force: true})
  }
}

export type ExtractAudioOptions = {
  output: string
  format?: AudioFormat
  start?: number
  end?: number
}

const AUDIO_CODEC_ARGS: Record<AudioFormat, string[]> = {
  mp3: ['-c:a', 'libmp3lame', '-q:a', '0'],
  m4a: ['-c:a', 'aac', '-b:a', '192k'],
  wav: ['-c:a', 'pcm_s16le'],
  flac: ['-c:a', 'flac'],
}

/**
 * Extract the primary audio track from a local media file into mp3, m4a, wav,
 * or flac, honoring optional start/end trim timestamps.
 */
export async function extractAudio(
  input: string,
  ffmpeg: string,
  options: ExtractAudioOptions,
  signal: AbortSignal,
  onProcessing: (progress?: Conversion) => void,
) {
  const source = path.resolve(input)
  const stat = await fs.stat(source)
  if (!stat.isFile()) throw new Error(`Expected a media file: ${source}`)

  onProcessing()
  let fullDuration = 0
  const streams = await inspectStreams(ffmpeg, source, signal, seconds => {
    fullDuration = seconds
  })
  if (!streams.audio) throw new Error('No audio track found in this file.')

  const start = options.start ?? 0
  const end = options.end !== undefined ? Math.min(options.end, fullDuration || options.end) : fullDuration
  const isTrimmed = options.start !== undefined || options.end !== undefined
  const duration = isTrimmed ? Math.max(0, end - start) : fullDuration
  if (isTrimmed && fullDuration > 0 && start >= fullDuration) {
    throw new Error(`--start (${start}s) is past the end of the file (${fullDuration.toFixed(1)}s).`)
  }
  const inputArgs: string[] = []
  if (options.start !== undefined) inputArgs.push('-ss', String(options.start))
  if (options.end !== undefined) inputArgs.push('-to', String(options.end))

  const format = options.format ?? 'mp3'
  await fs.mkdir(options.output, {recursive: true})
  const staging = await fs.mkdtemp(path.join(options.output, '.snag-audio-'))
  const temp = path.join(staging, `output.${format}`)
  try {
    await runFfmpegPass(ffmpeg, source, temp, duration, ['-vn', '-map', '0:a:0', ...AUDIO_CODEC_ARGS[format]], {
      signal,
      inputArgs,
      onProcessing,
    })
    const {size} = await fs.stat(temp)
    signal.throwIfAborted()
    const filepath = await publish(temp, path.join(options.output, `${path.parse(source).name}.${format}`))
    return {filepath, summary: `${formatBytes(size)} · ${format.toUpperCase()} audio${isTrimmed ? ' · trimmed' : ''}`}
  } finally {
    await fs.rm(staging, {recursive: true, force: true})
  }
}

export type ExtractFrameOptions = {
  output: string
  start?: number
}

/**
 * Grab a single lossless PNG frame from a local video at `options.start` (default 0s).
 */
export async function extractFrame(input: string, ffmpeg: string, options: ExtractFrameOptions, signal: AbortSignal) {
  const source = path.resolve(input)
  const stat = await fs.stat(source)
  if (!stat.isFile()) throw new Error(`Expected a video file: ${source}`)

  let fullDuration = 0
  await inspectStreams(ffmpeg, source, signal, seconds => {
    fullDuration = seconds
  })
  const start = options.start ?? 0
  if (fullDuration > 0 && start >= fullDuration) {
    throw new Error(`--start (${start}s) is past the end of the video (${fullDuration.toFixed(1)}s).`)
  }
  const inputArgs = start > 0 ? ['-ss', String(start)] : []
  await fs.mkdir(options.output, {recursive: true})
  const staging = await fs.mkdtemp(path.join(options.output, '.snag-frame-'))
  const temp = path.join(staging, 'frame.png')
  try {
    await runFfmpegPass(ffmpeg, source, temp, 0, ['-frames:v', '1', '-q:v', '2'], {
      signal,
      inputArgs,
    })
    const {size} = await fs.stat(temp)
    signal.throwIfAborted()
    const filepath = await publish(temp, path.join(options.output, `${path.parse(source).name}.frame.png`))
    return {filepath, summary: `${formatBytes(size)} · PNG frame`}
  } finally {
    await fs.rm(staging, {recursive: true, force: true})
  }
}
