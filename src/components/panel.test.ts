import assert from 'node:assert/strict'
import test from 'node:test'
import {TextRenderable} from '@opentui/core'
import {createTestRenderer} from '@opentui/core/testing'
import {themeFor} from '../theme.js'
import {createPanel} from './panel.js'

test('forced themes paint native border cells with the theme background', async () => {
  for (const mode of ['light', 'dark', 'auto'] as const) {
    const tr = await createTestRenderer({width: 30, height: 8})
    try {
      const theme = themeFor(mode)
      const panel = createPanel(tr.renderer, {title: 'Download', width: 20, theme})
      panel.add(new TextRenderable(tr.renderer, {content: 'item'}))
      tr.renderer.root.add(panel)
      await tr.renderOnce()

      const frame = tr.captureCharFrame()
      assert.match(frame, /Download/)
      assert.match(frame, /item/)

      const spans = tr.captureSpans()
      const borderSpan = spans.lines[0]?.spans.find(span => span.text.includes('╭'))
      assert.ok(borderSpan, `expected rounded top-left border cell in ${mode} theme`)

      if (mode === 'light') {
        assert.equal(borderSpan.bg.r, 1)
        assert.equal(borderSpan.bg.g, 1)
        assert.equal(borderSpan.bg.b, 1)
        assert.equal(borderSpan.bg.a, 1)
      } else if (mode === 'dark') {
        assert.ok(Math.abs(borderSpan.bg.r - 24 / 255) < 0.01)
        assert.ok(Math.abs(borderSpan.bg.g - 24 / 255) < 0.01)
        assert.ok(Math.abs(borderSpan.bg.b - 27 / 255) < 0.01)
        assert.equal(borderSpan.bg.a, 1)
      } else {
        assert.equal(borderSpan.bg.a, 0)
      }
    } finally {
      await tr.dispose()
    }
  }
})
