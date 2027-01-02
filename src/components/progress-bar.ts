import {type RenderContext, TextRenderable} from '@opentui/core'
import type {Theme} from '../theme.js'
import {chunk, paletteFor, styled} from './style.js'

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const
const SPARK_BLOCKS = '▁▂▃▄▅▆▇█'

/**
 * Compact rolling sparkline for live download speed / throughput samples.
 */
export class SpeedSparkline {
  private readonly samples: number[] = []
  private readonly maxSamples: number

  constructor(maxSamples = 10) {
    this.maxSamples = Math.max(2, maxSamples)
  }

  push(value: number | undefined): void {
    if (value === undefined || !Number.isFinite(value) || value < 0) return
    this.samples.push(value)
    if (this.samples.length > this.maxSamples) this.samples.shift()
  }

  reset(): void {
    this.samples.length = 0
  }

  render(): string {
    if (this.samples.length < 2) return ''
    const max = Math.max(...this.samples, 1)
    return this.samples
      .map(v => {
        const idx = Math.max(0, Math.min(SPARK_BLOCKS.length - 1, Math.round((v / max) * (SPARK_BLOCKS.length - 1))))
        return SPARK_BLOCKS[idx]!
      })
      .join('')
  }
}

export class ProgressBarView {
  readonly node: TextRenderable
  private tick = 0
  private percent: number | null
  private readonly width: number
  private theme: Theme

  constructor(ctx: RenderContext, options: {percent: number | null; width?: number; theme: Theme; id?: string}) {
    this.percent = options.percent
    this.width = options.width ?? 30
    this.theme = options.theme
    this.node = new TextRenderable(ctx, {
      id: options.id ?? 'progress-bar',
      height: 1,
      content: this.buildContent(),
    })
  }

  advance() {
    if (this.percent !== null) return
    this.tick++
    this.node.content = this.buildContent()
  }

  setPercent(percent: number) {
    if (percent === this.percent) return
    this.percent = percent
    this.node.content = this.buildContent()
  }

  private buildContent() {
    const palette = paletteFor(this.theme)
    const track = (length: number) => chunk('░'.repeat(length), {fg: palette.gray, dim: this.theme.dimSecondary})
    if (this.percent === null) {
      const size = Math.max(1, Math.floor(this.width / 5))
      const range = this.width - size
      const offset = range ? Math.abs(range - (this.tick % (range * 2))) : 0
      return styled(track(offset), chunk('█'.repeat(size), {fg: palette.accent}), track(range - offset), chunk('    …'))
    }
    const clamped = Math.max(0, Math.min(1, this.percent))
    const eighths = Math.round(clamped * this.width * 8)
    const filled = '█'.repeat(Math.floor(eighths / 8)) + '▏▎▍▌▋▊▉'.charAt((eighths % 8) - 1)
    const pct = `${Math.round(clamped * 100)}%`.padStart(4)
    return styled(
      chunk(filled, {fg: palette.accent}),
      track(this.width - filled.length),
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
