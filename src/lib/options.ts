import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {isThemeMode, type ThemeMode} from '../theme.js'
import type {CliArgs, Preferences} from './args.js'
import {type Preset, presets} from './optimize.js'
import type {DownloadChoice} from './ytdlp.js'

export function preferences(args: CliArgs, file = path.join(os.homedir(), '.config/yoinks/preferences.json')) {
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
  const options: {
    output: string
    format: 'mp4' | 'original' | 'audio'
    height: number
    cookies?: string
    preset?: Preset
    theme?: ThemeMode
  } = {
    output: path.resolve(args.output ?? saved.output ?? path.join(os.homedir(), 'Downloads')),
    format: args.format ?? (args.height !== undefined && saved.format === 'audio' ? 'mp4' : (saved.format ?? 'mp4')),
    height: args.height ?? saved.height ?? 0,
    ...(rawCookies !== undefined ? {cookies: rawCookies} : {}),
    ...(rawPreset !== undefined ? {preset: rawPreset} : {}),
    ...(rawTheme !== undefined ? {theme: rawTheme} : {}),
  }
  if (
    !['mp4', 'original', 'audio'].includes(options.format) ||
    !Number.isSafeInteger(options.height) ||
    options.height < 0 ||
    (options.cookies !== undefined &&
      (typeof options.cookies !== 'string' || !options.cookies || /\s/.test(options.cookies))) ||
    (options.preset !== undefined && !Object.hasOwn(presets, options.preset)) ||
    (options.theme !== undefined && !isThemeMode(options.theme))
  )
    throw new Error(`Invalid preferences in ${file}`)
  if (args.save) {
    fs.mkdirSync(path.dirname(file), {recursive: true})
    fs.writeFileSync(file, `${JSON.stringify(options, null, 2)}\n`)
  }
  return options
}

export function directChoice({format, height}: ReturnType<typeof preferences>): DownloadChoice {
  if (format === 'audio')
    return {
      kind: 'audio',
      label: 'audio only · mp3',
      args: ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0'],
    }
  const cap = height ? `[height<=?${height}]` : ''
  const selector = `bv*${cap}+ba/b${cap}`
  const quality = height ? `up to ${height}p` : 'best'
  if (format === 'original') return {kind: 'original', label: `${quality} · original`, args: ['-f', selector]}
  return {kind: 'video', label: `${quality} · mp4`, args: ['-f', selector, '--merge-output-format', 'mp4']}
}
