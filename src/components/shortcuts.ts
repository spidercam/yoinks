import {BoxRenderable, type RenderContext, TextRenderable} from '@opentui/core'
import {truncate} from '../lib/format.js'
import type {Theme} from '../theme.js'
import {chunk, paletteFor, styled} from './style.js'

export type ShortcutHint = {
  key: string
  label: string
  onClick?: () => void
}

/**
 * Footer bar of shortcut hints wrapped between items. Every clickable hint is its
 * own TextRenderable with native Zig hit-testing via `onMouseDown`.
 */
export class ShortcutsView {
  readonly box: BoxRenderable
  private readonly ctx: RenderContext
  private theme: Theme
  private leadingNode: TextRenderable | undefined
  private leadingSpinner = ''
  private leadingStatus = ''
  private items: ShortcutHint[] = []

  constructor(ctx: RenderContext, theme: Theme) {
    this.ctx = ctx
    this.theme = theme
    this.box = new BoxRenderable(ctx, {
      id: 'shortcuts-bar',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
      flexWrap: 'wrap',
      columnGap: 2,
    })
  }

  update(theme: Theme, items: ShortcutHint[], leading?: {spinner: string; status: string}) {
    this.theme = theme
    this.items = items
    this.leadingSpinner = leading?.spinner ?? ''
    this.box.width = Math.max(1, this.ctx.width - 2)
    this.leadingStatus = truncate(leading?.status ?? '', Math.max(1, this.ctx.width - 4))
    this.rebuild()
  }

  updateLeadingSpinner(spinner: string) {
    if (!this.leadingNode || !this.leadingStatus || this.leadingNode.isDestroyed) return
    const palette = paletteFor(this.theme)
    this.leadingSpinner = spinner
    this.leadingNode.content = styled(
      chunk(this.leadingSpinner, {fg: palette.primary}),
      chunk(` ${this.leadingStatus}`, {fg: palette.gray, dim: this.theme.dimSecondary}),
    )
  }

  private rebuild() {
    const palette = paletteFor(this.theme)
    for (const child of [...this.box.getChildren()]) {
      this.box.remove(child)
      child.destroy()
    }
    this.leadingNode = undefined

    if (this.leadingStatus) {
      this.leadingNode = new TextRenderable(this.ctx, {
        id: 'shortcut-leading',
        height: 1,
        content: styled(
          chunk(this.leadingSpinner, {fg: palette.primary}),
          chunk(` ${this.leadingStatus}`, {fg: palette.gray, dim: this.theme.dimSecondary}),
        ),
      })
      this.box.add(this.leadingNode)
    }

    this.items.forEach((item, index) => {
      const label = truncate(item.label, Math.max(1, this.ctx.width - item.key.length - 3))
      const content = (hover: boolean) =>
        styled(
          chunk(item.key, {fg: palette.accent, inverse: hover}),
          chunk(` ${label}`, {
            fg: hover ? palette.accent : palette.gray,
            inverse: hover,
            dim: !hover && this.theme.dimSecondary,
          }),
        )
      const hint = new TextRenderable(this.ctx, {
        id: `shortcut-item-${index}`,
        height: 1,
        flexShrink: 0,
        content: content(false),
        onMouseOver: () => {
          if (item.onClick) hint.content = content(true)
        },
        onMouseOut: () => {
          if (item.onClick) hint.content = content(false)
        },
        onMouseDown: event => {
          if (event.button === 0) item.onClick?.()
        },
      })
      this.box.add(hint)
    })
  }
}
