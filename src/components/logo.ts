import {BoxRenderable, type RenderContext, StyledText, type TextChunk, TextRenderable} from '@opentui/core'
import type {Theme} from '../theme.js'
import {chunk, paletteFor} from './style.js'

const ART = ['▓ ▓ █▀█ ▀█▀ █▀▄█ █ █ █▀▀', '▀█▀ █ ▓  ▓  █  ▓ ▓▀▄ ▀▀▓', ' ▀  ▀▀▀ ▀▀▀ ▀  ▀ ▀ ▀ ▀▀▀']
const GRID = ART.map(line => [...line])
const ROWS = GRID.length
const COLS = GRID[0]!.length

// intro: each glyph flickers in as ░, sharpens to ▒, then resolves
const INTRO_MS = 900
const INTRO_SPREAD_MS = 550
// shimmer: a tilted beam crosses the glyphs, thinning them one density step
const SWEEP_MS = 1000
const SWEEP_EVERY_MS = 7_000
const TILT = 2 // columns of lean per row — beam slants like /
const HALF = 2.4 // beam half-width
// full-cell blocks can swap to a lighter shade char; half-blocks (▀ ▄) must
// keep their glyph or the effect spills outside the letterform — they dim instead
const LIGHTER: Record<string, string> = {'█': '▒', '▓': '░'}
const HALF_BLOCKS = new Set(['▀', '▄'])

const ease = (t: number) => 1 - (1 - t) ** 3

type Phase = 'intro' | 'idle' | 'sweep'

function cellAt(ch: string, row: number, col: number, phase: Phase, t: number, delay: number, theme: Theme) {
  const palette = paletteFor(theme)
  if (ch === ' ' || phase === 'idle') return {ch, fg: palette.primary, dim: false}
  if (phase === 'intro') {
    const dt = t - delay
    if (dt < 0) return {ch: ' ', fg: palette.primary, dim: false}
    if (dt < 110) return {ch: HALF_BLOCKS.has(ch) ? ch : '░', fg: palette.gray, dim: theme.dimSecondary}
    if (dt < 220) return {ch: HALF_BLOCKS.has(ch) ? ch : '▒', fg: palette.gray, dim: theme.dimSecondary}
    return {ch, fg: palette.primary, dim: false}
  }
  const pMin = -TILT * ROWS - HALF
  const pMax = COLS + HALF
  const p = pMin + ease(t / SWEEP_MS) * (pMax - pMin)
  const d = Math.abs(col - (ROWS - 1 - row) * TILT - p)
  if (d <= HALF && 1 - d / HALF > 0.35) {
    if (HALF_BLOCKS.has(ch)) return {ch, fg: palette.gray, dim: theme.dimSecondary}
    return {ch: LIGHTER[ch] ?? ch, fg: palette.primary, dim: false}
  }
  return {ch, fg: palette.primary, dim: false}
}

function buildRowStyledText(row: number, phase: Phase, t: number, delays: number[], theme: Theme): StyledText {
  const palette = paletteFor(theme)
  const chunks: TextChunk[] = []
  let curText = ''
  let curFg = palette.primary
  let curDim = false
  let hasCur = false

  for (let col = 0; col < COLS; col++) {
    const cell = cellAt(GRID[row]![col]!, row, col, phase, t, delays[col]!, theme)
    if (hasCur && ((curFg === cell.fg && curDim === cell.dim) || cell.ch === ' ')) {
      curText += cell.ch
    } else {
      if (hasCur) chunks.push(chunk(curText, {fg: curFg, dim: curDim}))
      curText = cell.ch
      curFg = cell.fg
      curDim = cell.dim
      hasCur = true
    }
  }
  if (hasCur) chunks.push(chunk(curText, {fg: curFg, dim: curDim}))
  return new StyledText(chunks)
}

export class LogoView {
  readonly box: BoxRenderable
  private readonly rows: TextRenderable[]
  private readonly delays: number[][]
  private readonly animated: boolean
  private theme: Theme
  private phase: Phase
  private t = 0
  private destroyed = false
  private timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval> | undefined

  constructor(ctx: RenderContext, options: {theme: Theme; animated?: boolean; onClick?: () => void}) {
    this.theme = options.theme
    this.animated = options.animated ?? Boolean(process.stdout.isTTY)
    this.delays = GRID.map(row => row.map(() => Math.random() * INTRO_SPREAD_MS))
    this.phase = this.animated ? 'intro' : 'idle'

    this.box = new BoxRenderable(ctx, {
      id: 'yoinks-logo',
      flexDirection: 'column',
      flexShrink: 0,
      width: COLS,
      height: ROWS,
      onMouseDown: event => {
        if (event.button === 0) options.onClick?.()
      },
    })

    this.rows = GRID.map((_, row) => {
      const text = new TextRenderable(ctx, {
        id: `yoinks-logo-${row}`,
        height: 1,
        content: buildRowStyledText(row, this.phase, 0, this.delays[row]!, this.theme),
      })
      this.box.add(text)
      return text
    })

    if (this.animated) this.schedule()
  }

  setTheme(theme: Theme) {
    this.theme = theme
    this.paint()
  }

  private paint() {
    if (this.destroyed || this.box.isDestroyed) {
      this.destroy()
      return
    }
    for (let row = 0; row < ROWS; row++) {
      this.rows[row]!.content = buildRowStyledText(row, this.phase, this.t, this.delays[row]!, this.theme)
    }
  }

  private schedule() {
    this.clearTimer()
    if (this.destroyed) return
    if (this.phase === 'idle') {
      this.timer = setTimeout(() => {
        this.t = 0
        this.phase = 'sweep'
        this.paint()
        this.schedule()
      }, SWEEP_EVERY_MS)
      this.timer.unref?.()
      return
    }
    const duration = this.phase === 'intro' ? INTRO_MS : SWEEP_MS
    const start = Date.now()
    this.timer = setInterval(() => {
      const elapsed = Date.now() - start
      if (elapsed >= duration) {
        this.t = 0
        this.phase = 'idle'
        this.paint()
        this.schedule()
      } else {
        this.t = elapsed
        this.paint()
      }
    }, 33)
    this.timer.unref?.()
  }

  private clearTimer() {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  destroy() {
    this.destroyed = true
    this.clearTimer()
  }
}
