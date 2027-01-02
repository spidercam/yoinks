import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {isThemeMode, type ThemeMode} from '../theme.js'
import {
  type AudioFormat,
  type CliArgs,
  type FilenameStyle,
  isAudioFormat,
  isFilenameStyle,
  type Preferences,
} from './args.js'
import {type Preset, presets} from './optimize.js'
import type {DownloadChoice} from './ytdlp.js'

export const DEFAULT_PREFERENCES_FILE = path.join(os.homedir(), '.config/snag/preferences.json')

export type ResolvedPreferences = {
  output: string
  format: 'mp4' | 'original' | 'audio'
  audioFormat?: AudioFormat
  height: number
  cookies?: string
  preset?: Preset
  theme?: ThemeMode
  sponsorBlock?: boolean
  embedMeta?: boolean
  limitRate?: string
  filenameStyle?: FilenameStyle
}

export function savePreferences(options: ResolvedPreferences, file = DEFAULT_PREFERENCES_FILE): void {
  fs.mkdirSync(path.dirname(file), {recursive: true})
  fs.writeFileSync(file, `${JSON.stringify(options, null, 2)}\n`)
}

export function preferences(args: CliArgs, file = DEFAULT_PREFERENCES_FILE): ResolvedPreferences {
  let saved: Preferences = {}
  if (fs.existsSync(file)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      throw new Error(`Invalid preferences in ${file}`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Invalid preferences in ${file}`)
    }
    saved = parsed as Preferences
  }
  if (saved.output !== undefined && typeof saved.output !== 'string') {
    throw new Error(`Invalid preferences in ${file}`)
  }
  const rawCookies =
    args.cookies !== undefined
      ? args.cookies === 'none' || args.cookies === 'off'
        ? undefined
        : args.cookies
      : saved.cookies
  const rawPreset = args.preset ?? saved.preset
  const rawTheme = args.themeMode ?? saved.theme
  const rawAudioFormat = args.audioFormat ?? saved.audioFormat
  const rawSponsorBlock = args.sponsorBlock ?? saved.sponsorBlock
  const rawEmbedMeta = args.embedMeta ?? saved.embedMeta
  const rawLimitRate = args.limitRate ?? saved.limitRate
  const rawFilenameStyle = args.filenameStyle ?? saved.filenameStyle
  const options: ResolvedPreferences = {
    output: path.resolve(args.output ?? saved.output ?? path.join(os.homedir(), 'Downloads')),
    format: args.format ?? (args.height !== undefined && saved.format === 'audio' ? 'mp4' : (saved.format ?? 'mp4')),
    height: args.height ?? saved.height ?? 0,
    ...(rawAudioFormat !== undefined ? {audioFormat: rawAudioFormat} : {}),
    ...(rawCookies !== undefined ? {cookies: rawCookies} : {}),
    ...(rawPreset !== undefined ? {preset: rawPreset} : {}),
    ...(rawTheme !== undefined ? {theme: rawTheme} : {}),
    ...(rawSponsorBlock !== undefined ? {sponsorBlock: rawSponsorBlock} : {}),
    ...(rawEmbedMeta !== undefined ? {embedMeta: rawEmbedMeta} : {}),
    ...(rawLimitRate !== undefined ? {limitRate: rawLimitRate} : {}),
    ...(rawFilenameStyle !== undefined ? {filenameStyle: rawFilenameStyle} : {}),
  }
  if (
    !['mp4', 'original', 'audio'].includes(options.format) ||
    !Number.isSafeInteger(options.height) ||
    options.height < 0 ||
    (options.audioFormat !== undefined && !isAudioFormat(options.audioFormat)) ||
    (options.cookies !== undefined &&
      (typeof options.cookies !== 'string' || !options.cookies || /\s/.test(options.cookies))) ||
    (options.preset !== undefined && !Object.hasOwn(presets, options.preset)) ||
    (options.theme !== undefined && !isThemeMode(options.theme)) ||
    (options.sponsorBlock !== undefined && typeof options.sponsorBlock !== 'boolean') ||
    (options.embedMeta !== undefined && typeof options.embedMeta !== 'boolean') ||
    (options.limitRate !== undefined &&
      (typeof options.limitRate !== 'string' || !/^\d+(?:\.\d+)?[kmg]?$/i.test(options.limitRate))) ||
    (options.filenameStyle !== undefined && !isFilenameStyle(options.filenameStyle))
  )
    throw new Error(`Invalid preferences in ${file}`)
  if (args.save) {
    savePreferences(options, file)
  }
  return options
}

export function audioChoice(format: AudioFormat = 'mp3', sizeLabel = ''): DownloadChoice {
  return {
    kind: 'audio',
    label: `audio only · ${format}${sizeLabel}`,
    args: ['-f', 'ba/b', '-x', '--audio-format', format, '--audio-quality', '0'],
  }
}

export function directChoice({format, height, audioFormat}: ResolvedPreferences): DownloadChoice {
  if (format === 'audio') return audioChoice(audioFormat ?? 'mp3')
  const cap = height ? `[height<=?${height}]` : ''
  const selector = `bv*${cap}+ba/b${cap}`
  const quality = height ? `up to ${height}p` : 'best'
  if (format === 'original') return {kind: 'original', label: `${quality} · original`, args: ['-f', selector]}
  return {kind: 'video', label: `${quality} · mp4`, args: ['-f', selector, '--merge-output-format', 'mp4']}
}
