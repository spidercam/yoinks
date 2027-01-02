import {isThemeMode, type ThemeMode} from '../theme.js'
import {localFile} from './local.js'
import {type Preset, parseByteSize, presets} from './optimize.js'
import {isProbablyUrl} from './platforms.js'
import {parseTimestamp} from './quicktime.js'

export const AUDIO_FORMATS = ['mp3', 'm4a', 'wav', 'flac'] as const
export type AudioFormat = (typeof AUDIO_FORMATS)[number]

export function isAudioFormat(value: unknown): value is AudioFormat {
  return typeof value === 'string' && (AUDIO_FORMATS as readonly string[]).includes(value)
}

export const FILENAME_STYLES = ['title', 'uploader', 'date'] as const
export type FilenameStyle = (typeof FILENAME_STYLES)[number]

export function isFilenameStyle(value: unknown): value is FilenameStyle {
  return typeof value === 'string' && (FILENAME_STYLES as readonly string[]).includes(value)
}

export type Preferences = {
  format?: 'mp4' | 'original' | 'audio'
  audioFormat?: AudioFormat
  height?: number
  output?: string
  cookies?: string
  preset?: Preset
  theme?: ThemeMode
  sponsorBlock?: boolean
  embedMeta?: boolean
  limitRate?: string
  filenameStyle?: FilenameStyle
}

export type CliArgs = Preferences & {
  optimize?: Preset
  gif?: boolean
  hevc?: boolean
  maxSize?: number
  start?: number
  end?: number
  subs?: boolean | string
  template?: string
  keepOriginal?: boolean
  concurrency?: number
  urls?: string[]
  command?: 'doctor' | 'update'
  playlist?: boolean
  save?: boolean
  direct?: boolean
  help: boolean
  version: boolean
  initialUrl?: string
  themeMode?: ThemeMode
  error?: string
}

export function parseArgs(args: string[]): CliArgs {
  const result: CliArgs = {help: false, version: false}
  const positional: string[] = []
  let endOfOptions = false

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (!endOfOptions && arg === '--') {
      endOfOptions = true
      continue
    }
    if (endOfOptions) {
      const parts = arg.trim().split(/\s+/)
      if (parts.every(isProbablyUrl)) positional.push(...parts)
      else positional.push(localFile(arg) ?? arg)
      continue
    }
    if (arg === '-h' || arg === '--help') {
      result.help = true
    } else if (arg === '-v' || arg === '--version') {
      result.version = true
    } else if (arg === '--doctor' || arg === '--update') {
      if (args.length !== 1) return {...result, error: 'use this command alone'}
      result.command = arg === '--doctor' ? 'doctor' : 'update'
    } else if (arg === '--optimize') {
      result.optimize ??= 'balanced'
      result.direct = true
    } else if (arg === '--gif') {
      result.gif = true
      result.direct = true
    } else if (arg === '--sponsorblock') {
      result.sponsorBlock = true
    } else if (arg === '--no-sponsorblock') {
      result.sponsorBlock = false
    } else if (arg === '--embed-meta') {
      result.embedMeta = true
    } else if (arg === '--no-embed-meta') {
      result.embedMeta = false
    } else if (arg === '--limit-rate' || arg.startsWith('--limit-rate=')) {
      const value = arg === '--limit-rate' ? args[++index] : arg.slice('--limit-rate='.length)
      if (!value || !/^\d+(?:\.\d+)?[kmg]?$/i.test(value))
        return {...result, error: '--limit-rate needs a rate like 5M or 500K'}
      result.limitRate = value
    } else if (arg === '--template' || arg.startsWith('--template=')) {
      const value = arg === '--template' ? args[++index] : arg.slice('--template='.length)
      if (!value || value.startsWith('-')) return {...result, error: '--template needs an output template'}
      result.template = value
    } else if (arg === '--audio-format' || arg.startsWith('--audio-format=')) {
      const value = arg === '--audio-format' ? args[++index] : arg.slice('--audio-format='.length)
      if (!isAudioFormat(value)) return {...result, error: '--audio-format needs mp3, m4a, wav, or flac'}
      result.audioFormat = value
      result.format ??= 'audio'
      result.direct = true
    } else if (arg === '--hevc') {
      result.hevc = true
      result.optimize ??= 'balanced'
      result.direct = true
    } else if (arg === '--no-keep-original') {
      result.keepOriginal = false
    } else if (arg === '--max-size' || arg.startsWith('--max-size=')) {
      const value = arg === '--max-size' ? args[++index] : arg.slice('--max-size='.length)
      const bytes = value ? parseByteSize(value) : undefined
      if (!bytes) return {...result, error: '--max-size needs a size like 25MB, 10M, or 500KB'}
      result.maxSize = bytes
      result.optimize ??= 'balanced'
      result.direct = true
    } else if (arg === '--preset' || arg.startsWith('--preset=')) {
      const value = arg === '--preset' ? args[++index] : arg.slice('--preset='.length)
      if (!value || !Object.hasOwn(presets, value))
        return {...result, error: '--preset needs light, balanced, or maximum'}
      result.preset = value as Preset
      result.optimize = value as Preset
      result.direct = true
    } else if (arg === '--start' || arg.startsWith('--start=')) {
      const value = arg === '--start' ? args[++index] : arg.slice('--start='.length)
      const seconds = value ? parseTimestamp(value) : undefined
      if (seconds === undefined) return {...result, error: '--start needs a timestamp like 15, 1:30, or 0:01:30'}
      result.start = seconds
    } else if (arg === '--end' || arg.startsWith('--end=')) {
      const value = arg === '--end' ? args[++index] : arg.slice('--end='.length)
      const seconds = value ? parseTimestamp(value) : undefined
      if (seconds === undefined || seconds <= 0)
        return {...result, error: '--end needs a timestamp like 45, 2:00, or 0:02:00'}
      result.end = seconds
    } else if (arg === '--subs' || arg.startsWith('--subs=')) {
      if (arg === '--subs') {
        result.subs = true
      } else {
        const value = arg.slice('--subs='.length)
        if (!value || /\s/.test(value)) return {...result, error: '--subs needs language codes like en or en,es'}
        result.subs = value
      }
    } else if (arg === '--concurrency' || arg.startsWith('--concurrency=')) {
      const value = arg === '--concurrency' ? args[++index] : arg.slice('--concurrency='.length)
      const parsed = value && /^\d+$/.test(value) ? Number(value) : Number.NaN
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 16)
        return {...result, error: '--concurrency needs a number from 1 to 16'}
      result.concurrency = parsed
    } else if (arg === '--save') {
      result.save = true
    } else if (arg === '--playlist') {
      result.playlist = true
      result.direct = true
    } else if (arg === '--output' || arg.startsWith('--output=')) {
      const value = arg === '--output' ? args[++index] : arg.slice('--output='.length)
      if (!value || value.startsWith('-')) return {...result, error: '--output needs a directory'}
      result.output = value
    } else if (arg === '--cookies' || arg.startsWith('--cookies=')) {
      const value = arg === '--cookies' ? args[++index] : arg.slice('--cookies='.length)
      if (!value || value.startsWith('-') || /\s/.test(value))
        return {...result, error: '--cookies needs a browser name (e.g. safari, chrome, firefox, or none)'}
      result.cookies = value
    } else if (arg === '--audio' || arg === '--original' || arg === '--mp4') {
      if (result.format) return {...result, error: 'choose only one format'}
      result.format = arg.slice(2) as Preferences['format']
      result.direct = true
    } else if (arg === '--best' || /^--[1-9]\d{0,4}p$/.test(arg)) {
      if (result.height !== undefined) return {...result, error: 'choose only one resolution'}
      result.height = arg === '--best' ? 0 : Number(arg.slice(2, -1))
      result.direct = true
    } else if (arg === '--theme' || arg.startsWith('--theme=')) {
      const value = arg === '--theme' ? args[++index] : arg.slice('--theme='.length)
      if (!value) return {...result, error: '--theme needs a value: auto, light, or dark'}
      if (!isThemeMode(value)) return {...result, error: `unknown theme “${value}” — use auto, light, or dark`}
      result.themeMode = value
    } else if (arg.startsWith('-')) {
      return {...result, error: `unknown option “${arg}”`}
    } else {
      const parts = arg.trim().split(/\s+/)
      if (parts.every(isProbablyUrl)) positional.push(...parts)
      else positional.push(localFile(arg) ?? arg)
    }
  }

  if (result.start !== undefined && result.end !== undefined && result.end <= result.start)
    return {...result, error: '--end must be after --start'}
  if (result.format === 'audio' && result.height !== undefined) return {...result, error: 'audio has no resolution'}
  const local = positional.filter(input => !isProbablyUrl(input))
  if (!result.optimize && local.some(input => !localFile(input)))
    return {...result, error: 'expected HTTP(S) URLs or existing video files'}
  if (local.length && result.playlist) return {...result, error: '--playlist requires URLs'}
  if ((local.length || result.optimize) && result.format === 'original')
    return {...result, error: 'optimization requires MP4 video'}
  if (result.optimize && result.format === 'audio') return {...result, error: 'optimization requires MP4 video'}
  if (positional.length > 1) result.urls = positional
  result.initialUrl = positional[0]
  return result
}
