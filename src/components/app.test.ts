import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {createTestRenderer} from '@opentui/core/testing'
import {runApp} from '../app.js'
import {preferences} from '../lib/options.js'

function baseProps(overrides: Partial<Parameters<typeof runApp>[1]> = {}) {
  const options = preferences({help: false, version: false})
  return {
    options,
    optimizeOptions: {output: options.output, height: 0},
    animatedLogo: false,
    ...overrides,
  }
}

test('OpenTUI app renders input screen, accepts clipboard via Tab, and cycles themes with Ctrl+T', async () => {
  const tr = await createTestRenderer({width: 90, height: 30, kittyKeyboard: true})
  try {
    const appPromise = runApp(
      tr.renderer,
      baseProps({clipboardUrl: 'https://youtube.com/watch?v=dQw4w9WgXcQ', initialThemeMode: 'auto'}),
    )
    await tr.renderOnce()

    let frame = tr.captureCharFrame()
    assert.match(frame, /Paste a link or drop a video/)
    assert.match(frame, /link in your clipboard/)
    assert.match(frame, /theme:auto/)

    // Tab accepts clipboard URL
    tr.mockInput.pressTab()
    await tr.renderOnce()
    frame = tr.captureCharFrame()
    assert.match(frame, /from your clipboard/)

    // Ctrl+T cycles theme auto -> light -> dark
    tr.mockInput.pressKey('t', {ctrl: true})
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /theme:light/)

    tr.mockInput.pressKey('t', {ctrl: true})
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /theme:dark/)

    // Ctrl+C exits cleanly
    tr.mockInput.pressCtrlC()
    const outcome = await appPromise
    assert.deepEqual(outcome, {})
  } finally {
    await tr.dispose()
  }
})

test('OpenTUI app opens preset screen for local file, toggles h/r/s options, and backs out on Esc', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-app-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'sample.mov')
  await fs.writeFile(file, '')

  const tr = await createTestRenderer({width: 90, height: 30, kittyKeyboard: true})
  try {
    const appPromise = runApp(tr.renderer, baseProps({initialUrl: file}))
    await tr.renderOnce()

    let frame = tr.captureCharFrame()
    assert.match(frame, /sample\.mov/)
    assert.match(frame, /Balanced · everyday use/)
    assert.match(frame, /Original resolution · MP4/)

    // Toggle HEVC, resolution, and max size
    tr.mockInput.pressKey('h')
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /HEVC MP4/)

    tr.mockInput.pressKey('r')
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /Up to 1080p/)

    tr.mockInput.pressKey('s')
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /≤ 10 MB/)

    // Escape backs out to input screen keeping the path
    tr.mockInput.pressEscape()
    frame = await tr.waitForFrame(f => f.includes('Paste a link or drop a video'))
    assert.match(frame, /Paste a link or drop a video/)

    tr.mockInput.pressCtrlC()
    await appPromise
  } finally {
    await tr.dispose()
  }
})
