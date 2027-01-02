export const THEME_MODES = ['auto', 'light', 'dark'] as const
export type ThemeMode = (typeof THEME_MODES)[number]

export type Theme = {
  mode: ThemeMode
  /** Undefined means “use the terminal's own foreground/background”. */
  success: string
  error: string
  warning: string
  accent: string
  highlightBg?: string
  primary?: string
  gray?: string
  dark?: string
  background?: string
  dimSecondary: boolean
  inverseButton: boolean
}

const themes: Record<ThemeMode, Theme> = {
  auto: {
    mode: 'auto',
    success: '#29975b',
    error: '#d64d50',
    warning: '#ba851b',
    accent: '#398acb',

    // Leaving colors unset is more reliable than trying to detect whether a
    // terminal is light or dark. ANSI defaults already follow its theme.
    primary: undefined,
    gray: undefined,
    dark: undefined,
    background: undefined,
    dimSecondary: true,
    inverseButton: true,
  },
  light: {
    mode: 'light',
    success: '#147744',
    error: '#b52836',
    warning: '#925800',
    accent: '#135fb4',
    highlightBg: '#e5effc',

    primary: '#18181b',
    gray: '#52525b',
    dark: '#ffffff',
    background: '#ffffff',
    dimSecondary: false,
    inverseButton: false,
  },
  dark: {
    mode: 'dark',
    success: '#62d59a',
    error: '#ff808a',
    warning: '#f4bf64',
    accent: '#77baff',
    highlightBg: '#27374c',

    primary: '#ffffff',
    gray: '#a1a1aa',
    dark: '#18181b',
    background: '#18181b',
    dimSecondary: false,
    inverseButton: false,
  },
}

export function themeFor(mode: ThemeMode): Theme {
  return themes[mode]
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value)
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  return THEME_MODES[(THEME_MODES.indexOf(mode) + 1) % THEME_MODES.length]!
}
