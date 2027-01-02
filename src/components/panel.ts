import {BoxRenderable, type RenderContext} from '@opentui/core'
import type {Theme} from '../theme.js'
import {paletteFor, themeBackground} from './style.js'

/**
 * A rounded bordered panel with an embedded top-border title, rendered
 * natively by OpenTUI's Zig box renderer.
 */
export function createPanel(
  ctx: RenderContext,
  options: {
    id?: string
    title: string
    width: number
    theme: Theme
  },
): BoxRenderable {
  const palette = paletteFor(options.theme)
  return new BoxRenderable(ctx, {
    id: options.id,
    width: options.width,
    border: true,
    borderStyle: 'rounded',
    borderColor: palette.border,
    title: ` ${options.title} `,
    titleColor: palette.primary,
    titleAlignment: 'left',
    backgroundColor: themeBackground(options.theme),
    flexDirection: 'column',
    paddingLeft: 2,
    paddingRight: 2,
  })
}
