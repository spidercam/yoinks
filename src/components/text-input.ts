import {
  type KeyEvent,
  type PasteEvent,
  type RenderContext,
  StyledText,
  type TextChunk,
  TextRenderable,
} from '@opentui/core'
import type {Theme} from '../theme.js'
import {chunk, paletteFor, styled} from './style.js'

const wordLeft = (text: string, from: number) => {
  let i = from
  while (i > 0 && !/\w/.test(text[i - 1]!)) i--
  while (i > 0 && /\w/.test(text[i - 1]!)) i--
  return i
}

const wordRight = (text: string, from: number) => {
  let i = from
  while (i < text.length && !/\w/.test(text[i]!)) i++
  while (i < text.length && /\w/.test(text[i]!)) i++
  return i
}

const decoder = new TextDecoder()

type TextInputOptions = {
  id?: string
  value?: string
  placeholder?: string
  width?: number
  history?: string[]
  theme: Theme
  onChange: (value: string) => void
  onSubmit?: (value: string) => void
  submitOnPaste?: (value: string) => boolean
  onTab?: () => void
}

/**
 * Single-line readline editor rendered directly to a single OpenTUI
 * TextRenderable with zero virtual DOM overhead.
 * Supports: word jumps (⌥←/→, ⌥b/f), word delete (⌥⌫, ^w), kill line (^u/^k),
 * home/end (^a/^e), shift+arrow selection, ↑/↓ history recall,
 * native bracketed paste auto-submit, and horizontal scrolling.
 */
export class TextInputView {
  readonly node: TextRenderable
  private value: string
  private readonly placeholder: string
  private readonly width: number
  private readonly history: string[]
  private readonly theme: Theme
  private readonly onChange: (value: string) => void
  private readonly onSubmit?: (value: string) => void
  private readonly submitOnPaste?: (value: string) => boolean
  private readonly onTab?: () => void

  private cursor = 0
  private anchor: number | null = null
  private historyPos: number | null = null
  private draft = ''
  private offset = 0

  constructor(ctx: RenderContext, options: TextInputOptions) {
    this.value = options.value ?? ''
    this.cursor = this.value.length
    this.placeholder = options.placeholder ?? ''
    this.width = options.width ?? 40
    this.history = options.history ?? []
    this.theme = options.theme
    this.onChange = options.onChange
    this.onSubmit = options.onSubmit
    this.submitOnPaste = options.submitOnPaste
    this.onTab = options.onTab

    this.node = new TextRenderable(ctx, {
      id: options.id ?? 'text-input',
      height: 1,
      width: '100%',
      content: this.buildContent(),
    })
  }

  setValue(next: string) {
    this.value = next
    this.cursor = next.length
    this.anchor = null
    this.historyPos = null
    this.paint()
  }

  private getSelection(): [number, number] | null {
    if (this.anchor === null || this.anchor === this.cursor) return null
    return [Math.min(this.anchor, this.cursor), Math.max(this.anchor, this.cursor)]
  }

  private place(position: number, selecting = false) {
    if (selecting) {
      if (this.anchor === null) this.anchor = this.cursor
    } else {
      this.anchor = null
    }
    this.cursor = Math.max(0, Math.min(this.value.length, position))
    this.paint()
  }

  private edit(next: string, position: number) {
    this.value = next
    this.anchor = null
    this.cursor = Math.max(0, Math.min(next.length, position))
    this.historyPos = null
    this.paint()
    this.onChange(next)
  }

  private recall(text: string) {
    this.value = text
    this.anchor = null
    this.cursor = text.length
    this.paint()
    this.onChange(text)
  }

  private removeRange(start: number, end: number) {
    this.edit(this.value.slice(0, start) + this.value.slice(end), start)
  }

  private insertText(raw: string, isPaste: boolean) {
    const clean = raw.replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '')
    if (!clean) return
    const wasEmpty = this.value === ''
    const sel = this.getSelection()
    const [start, end] = sel ?? [this.cursor, this.cursor]
    const next = this.value.slice(0, start) + clean + this.value.slice(end)
    this.edit(next, start + clean.length)
    if ((isPaste || clean.length > 1) && wasEmpty && this.submitOnPaste?.(next.trim())) {
      this.onSubmit?.(next)
    }
  }

  handlePaste(event: PasteEvent): boolean {
    const text = decoder.decode(event.bytes)
    this.insertText(text, true)
    return true
  }

  handleKey(key: KeyEvent): boolean {
    const name = key.name
    const metaOrOption = key.meta || key.option

    if (name === 'return' || name === 'linefeed') {
      this.onSubmit?.(this.value)
      return true
    }
    if (name === 'tab') {
      this.onTab?.()
      return true
    }
    if (name === 'pageup' || name === 'pagedown') return true
    if (name === 'escape') {
      this.anchor = null
      this.paint()
      return true
    }

    if (name === 'up' || name === 'down') {
      if (this.history.length === 0) return true
      if (name === 'up') {
        if (this.historyPos === null) this.draft = this.value
        const next = this.historyPos === null ? 0 : Math.min(this.historyPos + 1, this.history.length - 1)
        if (next === this.historyPos) return true
        this.historyPos = next
        this.recall(this.history[next]!)
      } else if (this.historyPos !== null) {
        const next = this.historyPos - 1
        this.historyPos = next < 0 ? null : next
        this.recall(next < 0 ? this.draft : this.history[next]!)
      }
      return true
    }

    if (name === 'home') {
      this.place(0, key.shift)
      return true
    }
    if (name === 'end') {
      this.place(this.value.length, key.shift)
      return true
    }

    const sel = this.getSelection()

    if (name === 'left' || name === 'right') {
      const dir = name === 'left' ? -1 : 1
      if (sel && !key.shift) {
        this.place(dir < 0 ? sel[0] : sel[1])
        return true
      }
      const byWord = metaOrOption || key.ctrl
      const target = byWord
        ? dir < 0
          ? wordLeft(this.value, this.cursor)
          : wordRight(this.value, this.cursor)
        : this.cursor + dir
      this.place(target, key.shift)
      return true
    }

    if (name === 'backspace') {
      if (sel) {
        this.removeRange(sel[0], sel[1])
        return true
      }
      this.removeRange(metaOrOption ? wordLeft(this.value, this.cursor) : Math.max(0, this.cursor - 1), this.cursor)
      return true
    }

    if (name === 'delete') {
      if (sel) {
        this.removeRange(sel[0], sel[1])
        return true
      }
      this.removeRange(
        this.cursor,
        metaOrOption ? wordRight(this.value, this.cursor) : Math.min(this.value.length, this.cursor + 1),
      )
      return true
    }

    if (key.ctrl) {
      if (name === 'a') {
        this.place(0)
        return true
      }
      if (name === 'e') {
        this.place(this.value.length)
        return true
      }
      if (name === 'u') {
        this.removeRange(0, sel ? sel[1] : this.cursor)
        return true
      }
      if (name === 'k') {
        this.removeRange(sel ? sel[0] : this.cursor, this.value.length)
        return true
      }
      if (name === 'w') {
        const end = sel ? sel[1] : this.cursor
        this.removeRange(wordLeft(this.value, sel ? sel[0] : this.cursor), end)
        return true
      }
      return false
    }

    if (metaOrOption) {
      if (name === 'b') {
        this.place(wordLeft(this.value, this.cursor))
        return true
      }
      if (name === 'f') {
        this.place(wordRight(this.value, this.cursor))
        return true
      }
      return false
    }

    const seq = key.sequence
    if (seq && seq.length > 0 && !seq.startsWith('\x1b')) {
      this.insertText(seq, false)
      return true
    }

    return false
  }

  private paint() {
    this.node.content = this.buildContent()
  }

  private buildContent(): StyledText {
    const palette = paletteFor(this.theme)
    const span = Math.max(8, this.width)
    let offset = Math.min(this.offset, Math.max(0, this.value.length + 1 - span))
    if (this.cursor < offset) offset = this.cursor
    if (this.cursor > offset + span - 1) offset = this.cursor - span + 1
    this.offset = offset

    if (!this.value) {
      return styled(
        chunk(' ', {inverse: true}),
        chunk(this.placeholder.slice(0, span - 1), {fg: palette.gray, dim: this.theme.dimSecondary}),
      )
    }

    const sel = this.getSelection()
    const visibleLen = Math.min(span, this.value.length - offset + 1)
    const chunks: TextChunk[] = []

    let runText = ''
    let runInverse = false
    let hasRun = false

    for (let col = 0; col < visibleLen; col++) {
      const index = offset + col
      const selected = sel !== null && index >= sel[0] && index < sel[1]
      const atCursor = sel === null && index === this.cursor
      const inv = selected || atCursor
      const ch = this.value[index] ?? ' '
      if (hasRun && runInverse === inv) {
        runText += ch
      } else {
        if (hasRun) chunks.push(chunk(runText, {fg: palette.primary, inverse: runInverse}))
        runText = ch
        runInverse = inv
        hasRun = true
      }
    }
    if (hasRun) chunks.push(chunk(runText, {fg: palette.primary, inverse: runInverse}))
    return new StyledText(chunks)
  }
}
