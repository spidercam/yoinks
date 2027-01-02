import {BoxRenderable, type RenderContext, TextRenderable} from '@opentui/core'
import type {Theme} from '../theme.js'
import {chunk, paletteFor, styled} from './style.js'

export type PillSpec = {
  id: string
  label: string
  active: boolean
  onClick?: () => void
}

/**
 * Row of interactive inline toggle pills with hover feedback and accent
 * styling when active.
 */
export function createPillRow(
  ctx: RenderContext,
  options: {
    id: string
    width: number
    theme: Theme
    pills: readonly PillSpec[]
  },
): BoxRenderable {
  const {id, width, theme, pills} = options
  const palette = paletteFor(theme)
  const row = new BoxRenderable(ctx, {
    id,
    width,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    columnGap: 1,
  })

  for (const spec of pills) {
    const content = (hover: boolean) =>
      styled(
        chunk(` ${spec.label} `, {
          fg: spec.active || hover ? palette.accent : palette.gray,
          bg: palette.highlightBg,
          inverse: hover,
          bold: spec.active,
          dim: !spec.active && !hover && theme.dimSecondary,
        }),
      )
    const node = new TextRenderable(ctx, {
      id: `${id}-${spec.id}`,
      height: 1,
      flexShrink: 0,
      content: content(false),
      onMouseOver: () => {
        if (spec.onClick) node.content = content(true)
      },
      onMouseOut: () => {
        if (spec.onClick) node.content = content(false)
      },
      onMouseDown: event => {
        if (event.button === 0) spec.onClick?.()
      },
    })
    row.add(node)
  }

  return row
}
