import {spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {FilenameStyle} from './args.js'
import {publish} from './files.js'
import {resolveOutputTemplate} from './ytdlp.js'

export const TRANSCRIPT_FORMATS = ['txt', 'srt', 'vtt'] as const
export type TranscriptFormat = (typeof TRANSCRIPT_FORMATS)[number]

export function isTranscriptFormat(value: unknown): value is TranscriptFormat {
  return typeof value === 'string' && (TRANSCRIPT_FORMATS as readonly string[]).includes(value)
}

const TIMESTAMP_LINE_RE = /^\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}/

function decodeEntities(text: string): string {
  return text
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
}

/**
 * Convert a VTT or SRT subtitle payload into clean, deduplicated plain text.
 */
export function subtitleToPlainText(raw: string): string {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
  const out: string[] = []
  let inMetadataBlock = false

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      inMetadataBlock = false
      continue
    }
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(trimmed)) {
      inMetadataBlock = !trimmed.startsWith('WEBVTT')
      continue
    }
    if (inMetadataBlock) continue
    if (/^(Kind|Language):/i.test(trimmed)) continue
    if (/^\d+$/.test(trimmed)) continue
    if (TIMESTAMP_LINE_RE.test(trimmed)) continue

    // Strip VTT/SRT inline tags like <00:00:01.000>, <c>, <i>, {\an8}
    const cleaned = decodeEntities(
      trimmed
        .replace(/<[^>]+>/g, '')
        .replace(/\{\\[^}]+\}/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    if (!cleaned) continue

    const prev = out.at(-1)
    if (prev === cleaned) continue
    // YouTube auto-captions often repeat the previous line as a prefix of the next cue.
    if (prev && cleaned.startsWith(`${prev} `)) {
      out[out.length - 1] = cleaned
      continue
    }
    out.push(cleaned)
  }

  return out.length ? `${out.join('\n')}\n` : ''
}

export type TranscriptOptions = {
  ytdlp: string
  url: string
  outDir: string
  format: TranscriptFormat
  langs?: string
  cookies?: string
  proxy?: string
  filenameStyle?: FilenameStyle
  template?: string
}

/**
 * Download subtitles only (without downloading video/audio) and publish as
 * `.txt`, `.srt`, or `.vtt`.
 */
export async function downloadTranscript(opts: TranscriptOptions, signal?: AbortSignal): Promise<string[]> {
  await fs.mkdir(opts.outDir, {recursive: true})
  const staging = await fs.mkdtemp(path.join(path.resolve(opts.outDir), '.snag-sub-'))
  try {
    const outputTemplate = resolveOutputTemplate({
      playlist: false,
      filenameStyle: opts.filenameStyle,
      template: opts.template,
    })
    const subFormat = opts.format === 'srt' ? 'srt' : 'vtt'
    const args = [
      '--ignore-config',
      ...(opts.cookies ? ['--cookies-from-browser', opts.cookies] : []),
      ...(opts.proxy ? ['--proxy', opts.proxy] : []),
      '--skip-download',
      '--no-playlist',
      '--no-warnings',
      '--write-subs',
      '--write-auto-subs',
      '--sub-langs',
      opts.langs || 'en.*,en',
      '--convert-subs',
      subFormat,
      '-o',
      path.join(staging, outputTemplate),
      opts.url,
    ]

    await new Promise<void>((resolve, reject) => {
      const child = spawn(opts.ytdlp, args, {signal})
      let stderr = ''
      child.stderr.on('data', chunk => (stderr += chunk))
      child.on('error', reject)
      child.on('close', code => {
        if (signal?.aborted) {
          reject(new Error('Download cancelled.'))
          return
        }
        if (code === 0) resolve()
        else {
          const line = stderr
            .split('\n')
            .map(l => l.trim())
            .filter(l => l.startsWith('ERROR:'))
            .at(-1)
          reject(new Error(line ? line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '') : `yt-dlp exited with code ${code}`))
        }
      })
    })

    const entries = (await fs.readdir(staging)).filter(name => /\.(vtt|srt)$/i.test(name)).sort()
    if (!entries.length) {
      throw new Error('No subtitles or captions available for this video.')
    }

    const published: string[] = []
    for (const file of entries) {
      const sourcePath = path.join(staging, file)
      if (opts.format === 'txt') {
        const raw = await fs.readFile(sourcePath, 'utf8')
        const plain = subtitleToPlainText(raw)
        if (!plain) continue
        const txtPath = path.join(staging, `${path.parse(file).name}.txt`)
        await fs.writeFile(txtPath, plain, 'utf8')
        published.push(await publish(txtPath, path.join(path.resolve(opts.outDir), path.basename(txtPath))))
      } else {
        published.push(await publish(sourcePath, path.join(path.resolve(opts.outDir), file)))
      }
    }

    if (!published.length) {
      throw new Error('Subtitles were empty after cleaning.')
    }
    return published
  } finally {
    await fs.rm(staging, {recursive: true, force: true})
  }
}
