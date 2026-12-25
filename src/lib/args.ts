import {isThemeMode, type ThemeMode} from '../theme.js'

import {isProbablyUrl} from './platforms.js'

export type Preferences = {
  format?: 'mp4' | 'original' | 'audio'
  height?: number
  output?: string
  cookies?: string
}

export type CliArgs = Preferences & {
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

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '-h' || arg === '--help') {
      result.help = true
    } else if (arg === '-v' || arg === '--version') {
      result.version = true
    } else if (arg === '--doctor' || arg === '--update') {
      if (args.length !== 1) return {...result, error: 'use this command alone'}
      result.command = arg === '--doctor' ? 'doctor' : 'update'
    } else if (arg === '--save') {
      result.save = true
    } else if (arg === '--playlist') {
      result.playlist = true
      result.direct = true
    } else if (arg === '--output') {
      const value = args[++index]
      if (!value || value.startsWith('-')) return {...result, error: '--output needs a directory'}
      result.output = value
    } else if (arg === '--cookies') {
      const value = args[++index]
      if (!value || value.startsWith('-') || /\s/.test(value))
        return {...result, error: '--cookies needs a browser name (e.g. safari, chrome, firefox, or none)'}
      result.cookies = value
    } else if (arg.startsWith('--cookies=')) {
      const value = arg.slice('--cookies='.length)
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
    } else if (arg === '--theme') {
      const value = args[++index]
      if (!value) return {...result, error: '--theme needs a value: auto, light, or dark'}
      if (!isThemeMode(value)) return {...result, error: `unknown theme “${value}” — use auto, light, or dark`}
      result.themeMode = value
    } else if (arg.startsWith('--theme=')) {
      const value = arg.slice('--theme='.length)
      if (!isThemeMode(value)) return {...result, error: `unknown theme “${value}” — use auto, light, or dark`}
      result.themeMode = value
    } else if (arg.startsWith('-')) {
      return {...result, error: `unknown option “${arg}”`}
    } else {
      positional.push(...arg.trim().split(/\s+/))
    }
  }

  if (result.format === 'audio' && result.height !== undefined) return {...result, error: 'audio has no resolution'}
  if (positional.some(url => !isProbablyUrl(url))) return {...result, error: 'expected HTTP(S) URLs'}
  if (positional.length > 1) result.urls = positional
  result.initialUrl = positional[0]
  return result
}
