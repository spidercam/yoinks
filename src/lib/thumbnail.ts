import {spawn} from 'node:child_process'
import {RGBA} from '@opentui/core'
import {chunk, styled} from '../components/style.js'

const width = 20
const height = 10

export function thumbnailRows(rgb: Buffer) {
  if (rgb.length !== width * height * 3) return
  const color = (i: number) => RGBA.fromInts(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!)
  return Array.from({length: height / 2}, (_, y) =>
    styled(
      ...Array.from({length: width}, (_, x) => {
        const i = (2 * y * width + x) * 3
        return chunk('▀', {fg: color(i), bg: color(i + width * 3)})
      }),
    ),
  )
}

export async function loadThumbnail(url: string, ffmpeg: string) {
  if (!/^https?:\/\//i.test(url)) return
  const signal = AbortSignal.timeout(5000)
  const response = await fetch(url, {signal})
  if (!response.ok || !response.body) return
  const bytes: Uint8Array[] = []
  let length = 0
  for await (const part of response.body) {
    length += part.length
    if (length > 4 * 1024 * 1024) return
    bytes.push(part)
  }
  const child = spawn(
    ffmpeg,
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'pipe',
      '-f',
      'image2pipe',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-vf',
      `scale=${width}:${height}`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    {signal, stdio: ['pipe', 'pipe', 'ignore']},
  )
  const pixels: Buffer[] = []
  child.stdout.on('data', data => pixels.push(data))
  child.stdin.on('error', () => {})
  const done = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  child.stdin.end(Buffer.concat(bytes))
  if ((await done) === 0) return thumbnailRows(Buffer.concat(pixels))
}
