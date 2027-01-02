import assert from 'node:assert/strict'
import test from 'node:test'
import {createTestRenderer} from '@opentui/core/testing'
import {thumbnailRows} from '../lib/thumbnail.js'
import {themeFor} from '../theme.js'
import {ProgressBarView, SpeedSparkline} from './progress-bar.js'
import {SelectListView} from './select-list.js'

test('progress bar slides, then renders every eighth without changing width', async () => {
  const tr = await createTestRenderer({width: 20, height: 2})
  try {
    const bar = new ProgressBarView(tr.renderer, {percent: null, width: 8, theme: themeFor('auto')})
    tr.renderer.root.add(bar.node)
    await tr.renderOnce()
    const frame = tr.captureCharFrame()
    bar.advance()
    await tr.renderOnce()
    assert.notEqual(frame, tr.captureCharFrame())
    for (const [index, glyph] of [...'▏▎▍▌▋▊▉█'].entries()) {
      bar.setPercent((index + 1) / 64)
      await tr.renderOnce()
      assert.ok(tr.captureCharFrame().startsWith(glyph + '░'.repeat(7)))
    }
  } finally {
    await tr.dispose()
  }
})

test('list aligns metadata, highlights and scrolls selection through wraparound', async () => {
  const tr = await createTestRenderer({width: 24, height: 4})
  try {
    const list = new SelectListView(tr.renderer, {
      theme: themeFor('dark'),
      width: 24,
      maxRows: 2,
      items: ['One', 'Two', 'Three'].map(value => ({label: value, value, meta: '1 MB'})),
      onSelect: () => {},
    })
    tr.renderer.root.add(list.box)
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /❯ One {15}1 MB/)
    assert.doesNotMatch(tr.captureCharFrame(), /Three/)
    assert.ok(tr.captureSpans().lines[0]!.spans[0]!.bg.a > 0)
    list.selectIndex(-1)
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /❯ Three/)
    assert.doesNotMatch(tr.captureCharFrame(), /One/)
    list.selectIndex(3)
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /❯ One/)
  } finally {
    await tr.dispose()
  }
})

test('thumbnail pairs upper and lower RGB pixels and rejects incomplete frames', () => {
  assert.equal(thumbnailRows(Buffer.alloc(10)), undefined)
  const rgb = Buffer.alloc(600)
  rgb[0] = 255
  rgb[61] = 255
  const rows = thumbnailRows(rgb)!
  assert.equal(rows.length, 5)
  assert.equal(rows[0]!.chunks.length, 20)
  const pixel = rows[0]!.chunks[0]!
  assert.equal(pixel.text, '▀')
  assert.equal(pixel.fg?.r, 1)
  assert.equal(pixel.bg?.g, 1)
})

test('SpeedSparkline renders bounded unicode sparkline bars', () => {
  const spark = new SpeedSparkline(4)
  assert.equal(spark.render(), '')
  spark.push(100)
  assert.equal(spark.render(), '')
  spark.push(500)
  spark.push(1000)
  spark.push(250)
  spark.push(1000)
  const rendered = spark.render()
  assert.equal(rendered.length, 4)
  assert.match(rendered, /^[▁▂▃▄▅▆▇█]{4}$/)
  spark.reset()
  assert.equal(spark.render(), '')
})
