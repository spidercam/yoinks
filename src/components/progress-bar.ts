import {type RenderContext, TextRenderable} from '@opentui/core'
import type {Theme} from '../theme.js'
import {chunk, paletteFor, styled} from './style.js'

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const

export class ProgressBarView {
  readonly node: TextRenderable
  private percent: number
  private readonly width: number
  private theme: Theme

  constructor(ctx: RenderContext, options: {percent: number; width?: number; theme: Theme; id?: string}) {
    this.percent = options.percent
    this.width = options.width ?? 30
    this.theme = options.theme
    this.node = new TextRenderable(ctx, {
      id: options.id ?? 'progress-bar',
      height: 1,
      content: this.buildContent(),
    })
  }

  setPercent(percent: number) {
    if (percent === this.percent) return
    this.percent = percent
    this.node.content = this.buildContent()
  }

  private buildContent() {
    const palette = paletteFor(this.theme)
    const clamped = Math.max(0, Math.min(1, this.percent))
    const filled = Math.round(clamped * this.width)
    const pct = `${Math.round(clamped * 100)}%`.padStart(4)
    return styled(
      chunk('█'.repeat(filled), {fg: palette.primary}),
      chunk('░'.repeat(this.width - filled), {fg: palette.gray, dim: this.theme.dimSecondary}),
      chunk(` ${pct}`, {fg: palette.primary}),
    )
  }
}

/**
 * Lightweight braille spinner timer — drives one or more callbacks at 80ms
 * with minimal allocation and zero tree reconciliation.
 */
export class SpinnerTicker {
  private index = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly listeners = new Set<(frame: string) => void>()

  current(): string {
    return SPINNER_FRAMES[this.index]!
  }

  subscribe(fn: (frame: string) => void): () => void {
    this.listeners.add(fn)
    if (!this.timer) {
      this.timer = setInterval(() => {
        this.index = (this.index + 1) % SPINNER_FRAMES.length
        const frame = SPINNER_FRAMES[this.index]!
        for (const listener of this.listeners) listener(frame)
      }, 80)
      this.timer.unref?.()
    }
    return () => {
      this.listeners.delete(fn)
      if (this.listeners.size === 0) this.stop()
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }
}
