import {BoxRenderable, type Renderable, type RenderContext, TextRenderable} from '@opentui/core'
import type {Theme} from '../theme.js'
import {chunk, paletteFor, styled} from './style.js'

const frameButtonWidth = (label: string) => label.length + 4

/**
 * Single-line input frame with an embedded top-border title and an optional
 * solid button forged onto the right edge. The button owns native `onMouseDown`
 * hit-testing via OpenTUI's Zig layout engine.
 */
export function createFramedInput(
  ctx: RenderContext,
  options: {
    id?: string
    title: string
    width: number
    button?: string
    buttonDim?: boolean
    theme: Theme
    child: Renderable
    onButtonClick?: () => void
  },
): BoxRenderable {
  const {title, width, button, theme, child, onButtonClick} = options
  const buttonDim = Boolean(options.buttonDim)
  const id = options.id ?? 'framed-input'
  const palette = paletteFor(theme)
  const inner = width - 2
  const tail = Math.max(0, inner - title.length - 3)
  const buttonW = button ? frameButtonWidth(button) : 0
  const borderStyle = {fg: palette.gray, dim: theme.dimSecondary}

  const box = new BoxRenderable(ctx, {
    id,
    flexDirection: 'row',
    width: width + buttonW,
    height: 3,
    flexShrink: 0,
  })

  const leftCol = new BoxRenderable(ctx, {
    id: `${id}-left`,
    flexDirection: 'column',
    width,
    height: 3,
  })

  leftCol.add(
    new TextRenderable(ctx, {
      id: `${id}-top`,
      height: 1,
      content: styled(
        chunk('╭─ ', borderStyle),
        chunk(title, {fg: palette.primary}),
        chunk(` ${'─'.repeat(tail)}${button ? '─' : '╮'}`, borderStyle),
      ),
    }),
  )

  const middleRow = new BoxRenderable(ctx, {
    id: `${id}-mid`,
    flexDirection: 'row',
    width,
    height: 1,
    overflow: 'hidden',
  })

  middleRow.add(
    new TextRenderable(ctx, {
      id: `${id}-prefix`,
      height: 1,
      width: 4,
      flexShrink: 0,
      content: styled(chunk('│ ', borderStyle), chunk('❯ ', {fg: palette.accent})),
    }),
  )

  const slotBox = new BoxRenderable(ctx, {
    id: `${id}-slot`,
    flexGrow: 1,
    height: 1,
    overflow: 'hidden',
  })
  slotBox.add(child)
  middleRow.add(slotBox)

  if (!button) {
    middleRow.add(
      new TextRenderable(ctx, {
        id: `${id}-right`,
        height: 1,
        width: 2,
        flexShrink: 0,
        content: styled(chunk(' │', borderStyle)),
      }),
    )
  }

  leftCol.add(middleRow)
  leftCol.add(
    new TextRenderable(ctx, {
      id: `${id}-bot`,
      height: 1,
      content: styled(chunk(`╰${'─'.repeat(inner)}${button ? '─' : '╯'}`, borderStyle)),
    }),
  )
  box.add(leftCol)

  if (button) {
    const paintButton = (hover: boolean) => {
      const fillColor = hover ? palette.accent : buttonDim ? palette.gray : palette.primary
      const capStyle = {fg: fillColor, bold: true, dim: buttonDim && theme.dimSecondary}
      return [
        styled(chunk('▄'.repeat(buttonW), capStyle)),
        styled(
          chunk(`  ${button}  `, {
            bg: theme.inverseButton && !hover ? undefined : fillColor,
            fg: theme.inverseButton ? undefined : palette.dark,
            inverse: theme.inverseButton && !buttonDim && !hover,
            dim: buttonDim && theme.dimSecondary,
            bold: true,
          }),
        ),
        styled(chunk('▀'.repeat(buttonW), capStyle)),
      ]
    }
    const rows = paintButton(false).map(
      (content, index) =>
        new TextRenderable(ctx, {
          id: `${id}-btn-${['top', 'mid', 'bot'][index]}`,
          height: 1,
          content,
        }),
    )
    const highlight = (hover: boolean) => {
      if (!buttonDim)
        paintButton(hover).forEach((content, index) => {
          rows[index]!.content = content
        })
    }
    const buttonBox = new BoxRenderable(ctx, {
      onMouseOver: () => highlight(true),
      onMouseOut: () => highlight(false),
      id: `${id}-btn`,
      flexDirection: 'column',
      width: buttonW,
      height: 3,
      onMouseDown: event => {
        if (event.button === 0 && !buttonDim) onButtonClick?.()
      },
    })
    for (const row of rows) buttonBox.add(row)
    box.add(buttonBox)
  }

  return box
}
