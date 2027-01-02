import {BoxRenderable, type KeyEvent, type RenderContext, TextRenderable} from '@opentui/core'
import {truncate} from '../lib/format.js'
import type {Theme} from '../theme.js'
import {chunk, paletteFor, styled} from './style.js'

export type SelectItem<T> = {
  value: T
  label: string
  meta?: string
}

/**
 * High-performance selectable list with native mouse click & hover support.
 * Only the old and new selections need restyling when the viewport moves.
 */
export class SelectListView<T> {
  readonly box: BoxRenderable
  private readonly rows: TextRenderable[]
  private readonly items: readonly SelectItem<T>[]
  private readonly onSelect: (item: SelectItem<T>, index: number) => void
  private readonly onHighlight?: (item: SelectItem<T>, index: number) => void
  private offset = 0
  private readonly limit: number
  private readonly width: number
  private selectedIndex: number
  private theme: Theme

  constructor(
    ctx: RenderContext,
    options: {
      id?: string
      items: readonly SelectItem<T>[]
      width?: number
      maxRows?: number
      initialIndex?: number
      theme: Theme
      onSelect: (item: SelectItem<T>, index: number) => void
      onHighlight?: (item: SelectItem<T>, index: number) => void
    },
  ) {
    this.items = options.items
    this.theme = options.theme
    this.onSelect = options.onSelect
    this.onHighlight = options.onHighlight
    this.selectedIndex = Math.max(0, Math.min(options.initialIndex ?? 0, Math.max(0, options.items.length - 1)))

    this.width = options.width ?? ctx.width
    this.limit = Math.max(1, options.maxRows ?? ctx.height)
    this.offset = Math.max(0, this.selectedIndex - this.limit + 1)
    this.box = new BoxRenderable(ctx, {
      id: options.id ?? 'select-list',
      flexDirection: 'column',
      width: '100%',
    })

    this.rows = this.items.map((item, index) => {
      const row = new TextRenderable(ctx, {
        id: `${options.id ?? 'select-list'}-row-${index}`,
        height: 1,
        visible: index >= this.offset && index < this.offset + this.limit,
        width: '100%',
        content: this.buildRow(index),
        onMouseDown: event => {
          if (event.button === 0) {
            this.selectIndex(index)
            this.onSelect(item, index)
          }
        },
        onMouseOver: () => {
          this.selectIndex(index)
        },
      })
      this.box.add(row)
      return row
    })
  }

  getSelectedItem(): SelectItem<T> | undefined {
    return this.items[this.selectedIndex]
  }

  selectIndex(next: number) {
    if (this.items.length === 0) return
    const clamped = ((next % this.items.length) + this.items.length) % this.items.length
    if (clamped === this.selectedIndex) return
    const prev = this.selectedIndex
    this.selectedIndex = clamped
    const offset = Math.max(clamped - this.limit + 1, Math.min(this.offset, clamped))
    if (offset !== this.offset) {
      this.offset = offset
      this.rows.forEach((row, index) => {
        row.visible = index >= offset && index < offset + this.limit
      })
    }
    this.rows[prev]!.content = this.buildRow(prev)
    this.rows[clamped]!.content = this.buildRow(clamped)
    this.onHighlight?.(this.items[clamped]!, clamped)
  }

  handleKey(key: KeyEvent): boolean {
    if (this.items.length === 0) return false
    if (key.name === 'up' || (!key.ctrl && !key.meta && key.name === 'k')) {
      this.selectIndex(this.selectedIndex - 1)
      return true
    }
    if (key.name === 'down' || (!key.ctrl && !key.meta && key.name === 'j')) {
      this.selectIndex(this.selectedIndex + 1)
      return true
    }
    if (key.name === 'return' || key.name === 'linefeed') {
      const item = this.items[this.selectedIndex]
      if (item) this.onSelect(item, this.selectedIndex)
      return true
    }
    if (!key.ctrl && !key.meta && key.name.length === 1 && key.name >= '1' && key.name <= '9') {
      const index = Number(key.name) - 1
      if (index < this.items.length) {
        this.selectIndex(index)
        this.onSelect(this.items[index]!, index)
        return true
      }
    }
    return false
  }

  private buildRow(index: number) {
    const palette = paletteFor(this.theme)
    const selected = index === this.selectedIndex
    const item = this.items[index]!
    const bg = selected ? palette.highlightBg : undefined
    const space = Math.max(0, this.width - 2)
    const meta = item.meta && item.label.length + item.meta.length < space ? item.meta : ''
    const label = truncate(item.label, space).padEnd(space - meta.length)
    return styled(
      chunk(selected ? '❯ ' : '  ', {fg: palette.accent, bg}),
      chunk(label, {fg: palette.primary, bold: selected, bg}),
      chunk(meta, {fg: palette.gray, dim: this.theme.dimSecondary, bg}),
    )
  }
}
