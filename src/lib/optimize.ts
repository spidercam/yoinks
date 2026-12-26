import fs from 'node:fs/promises'
import path from 'node:path'
import {publish} from './files.js'
import {formatBytes} from './format.js'
import {convertVideo, inspectStreams, type Conversion} from './quicktime.js'

export const presets = {
  balanced: {label: 'Balanced · everyday use', crf: '24', quality: '50', audio: '128k'},
  light: {label: 'Light · higher quality', crf: '20', quality: '62', audio: '160k'},
  maximum: {label: 'Maximum · smallest size', crf: '30', quality: '35', audio: '96k'},
}
export type Preset = keyof typeof presets

export async function optimize(
  input: string, ffmpeg: string, preset: Preset,
  options: {output: string; height: number},
  signal: AbortSignal, onProcessing: (progress?: Conversion) => void,
) {
  const source = path.resolve(input)
  const stat = await fs.stat(source)
  if (!stat.isFile()) throw new Error(`Expected a video file: ${source}`)
  onProcessing()
  let duration = 0
  await inspectStreams(ffmpeg, source, signal, seconds => { duration = seconds })
  const {crf, quality, audio} = presets[preset]
  const height = options.height ? `min(ih,${options.height})` : 'ih'
  const args = [
    '-map', '0:V:0', '-map', '0:a:0?',
    '-c:v', 'libx264', '-crf', crf, '-preset', 'medium', '-pix_fmt', 'yuv420p',
    '-vf', `scale=-2:'trunc(${height}/2)*2'`,
    '-c:a', 'aac', '-b:a', audio, '-movflags', '+faststart',
  ]
  await fs.mkdir(options.output, {recursive: true})
  const staging = await fs.mkdtemp(path.join(options.output, '.yoinks-'))
  const temp = path.join(staging, 'output.mp4')
  try {
    await convertVideo(ffmpeg, source, temp, duration, args, quality, {signal, onProcessing})
    const {size} = await fs.stat(temp)
    signal.throwIfAborted()
    const sizes = `${formatBytes(stat.size)} → ${formatBytes(size)}`
    if (size >= stat.size) return {filepath: source, summary: `${sizes} · 0% saved · kept original only`}
    const filepath = await publish(temp, path.join(options.output, `${path.parse(source).name}.optimized.mp4`))
    const saved = (100 * (stat.size - size) / stat.size).toFixed(1)
    return {filepath, summary: `${sizes} · ${saved}% saved`}
  } finally {
    await fs.rm(staging, {recursive: true, force: true})
  }
}
