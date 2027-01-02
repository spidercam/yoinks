import {BoxRenderable, type RenderContext, TextRenderable} from '@opentui/core'
import type {Theme} from '../theme.js'
import {chunk, paletteFor, styled} from './style.js'

export type ShortcutHint = {
  key: string
  label: string
  onClick?: () => void
}

/**
 * Footer bar of shortcut hints joined by `  ·  `. Every clickable hint is its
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
      height: 1,
    })
  }

  update(theme: Theme, items: ShortcutHint[], leading?: {spinner: string; status: string}) {
    this.theme = theme
    this.items = items
    this.leadingSpinner = leading?.spinner ?? ''
    this.leadingStatus = leading?.status ?? ''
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

    const addSep = (id: string) => {
      this.box.add(
        new TextRenderable(this.ctx, {
          id,
          height: 1,
          content: styled(chunk('  ·  ', {fg: palette.gray, dim: this.theme.dimSecondary})),
        }),
      )
    }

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
      if (this.items.length > 0) addSep('shortcut-sep-leading')
    }

    this.items.forEach((item, index) => {
      if (index > 0) addSep(`shortcut-sep-${index}`)
      this.box.add(
        new TextRenderable(this.ctx, {
          id: `shortcut-item-${index}`,
          height: 1,
          content: styled(
            chunk(item.key, {fg: palette.primary}),
            chunk(` ${item.label}`, {fg: palette.gray, dim: this.theme.dimSecondary}),
          ),
          onMouseDown: item.onClick
            ? event => {
                if (event.button === 0) item.onClick?.()
              }
            : undefined,
        }),
      )
    })
  }
}
