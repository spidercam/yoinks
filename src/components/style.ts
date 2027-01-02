import {RGBA, StyledText, TextAttributes, type TextChunk} from '@opentui/core'
import {type Theme, type ThemeMode, themeFor} from '../theme.js'

type ThemePalette = {
  success: RGBA
  error: RGBA
  warning: RGBA
  accent: RGBA
  highlightBg?: RGBA
  primary?: RGBA
  gray?: RGBA
  dark?: RGBA
  background?: RGBA
  border: RGBA
}

const TRANSPARENT = RGBA.fromValues(0, 0, 0, 0)
const AUTO_BORDER = RGBA.fromHex('#71717a')

const paletteCache = new Map<ThemeMode, ThemePalette>()

export function paletteFor(theme: Theme): ThemePalette {
  let cached = paletteCache.get(theme.mode)
  if (!cached) {
    const resolved = themeFor(theme.mode)
    cached = {
      success: RGBA.fromHex(resolved.success),
      error: RGBA.fromHex(resolved.error),
      warning: RGBA.fromHex(resolved.warning),
      accent: RGBA.fromHex(resolved.accent),
      highlightBg: resolved.highlightBg ? RGBA.fromHex(resolved.highlightBg) : undefined,
      primary: resolved.primary ? RGBA.fromHex(resolved.primary) : undefined,
      gray: resolved.gray ? RGBA.fromHex(resolved.gray) : undefined,
      dark: resolved.dark ? RGBA.fromHex(resolved.dark) : undefined,
      background: resolved.background ? RGBA.fromHex(resolved.background) : undefined,
      border: resolved.gray ? RGBA.fromHex(resolved.gray) : AUTO_BORDER,
    }
    paletteCache.set(theme.mode, cached)
  }
  return cached
}

export function themeBackground(theme: Theme): RGBA {
  return paletteFor(theme).background ?? TRANSPARENT
}

type ChunkStyle = {
  fg?: RGBA
  bg?: RGBA
  bold?: boolean
  dim?: boolean
  inverse?: boolean
}

export function chunk(text: string, style?: ChunkStyle): TextChunk {
  let attributes = TextAttributes.NONE
  if (style?.bold) attributes |= TextAttributes.BOLD
  if (style?.dim) attributes |= TextAttributes.DIM
  if (style?.inverse) attributes |= TextAttributes.INVERSE
  return {
    __isChunk: true,
    text,
    fg: style?.fg,
    bg: style?.bg,
    attributes,
  }
}

export function styled(...chunks: TextChunk[]): StyledText {
  return new StyledText(chunks)
}
