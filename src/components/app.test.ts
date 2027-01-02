import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {createTestRenderer} from '@opentui/core/testing'
import {runApp} from '../app.js'
import {DEFAULT_ARCHIVE_FILE, preferences} from '../lib/options.js'

async function checkHover(tr: Awaited<ReturnType<typeof createTestRenderer>>, text: string) {
  const lines = tr.captureCharFrame().split('\n')
  const y = lines.findIndex(line => line.includes(text))
  assert.ok(y >= 0, lines.join('\n'))
  const before = tr.captureSpans().lines[y]
  await tr.mockMouse.moveTo(lines[y]!.indexOf(text) + 1, y)
  await tr.renderOnce()
  assert.notDeepEqual(tr.captureSpans().lines[y], before, text)
  await tr.mockMouse.moveTo(0, 0)
  await tr.renderOnce()
  assert.deepEqual(tr.captureSpans().lines[y], before, text)
}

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

    await checkHover(tr, '  snag  ')
    await checkHover(tr, 'theme:auto')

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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'snag-app-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'sample.mov')
  await fs.writeFile(file, '')

  const tr = await createTestRenderer({width: 90, height: 30, kittyKeyboard: true})
  try {
    const appPromise = runApp(tr.renderer, baseProps({initialUrl: file}))
    await tr.renderOnce()

    let frame = tr.captureCharFrame()
    assert.match(frame, /sample\.mov/)
    assert.match(frame, /Balanced\s+everyday use/)
    assert.match(frame, /\[h\] MP4.*\[r\] Orig/)

    // Toggle HEVC, resolution, and max size
    tr.mockInput.pressKey('h')
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /HEVC/)

    tr.mockInput.pressKey('r')
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /1080p/)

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

test('narrow preset wraps hints and pills, supports mouse and preserves selection', async () => {
  const tr = await createTestRenderer({width: 36, height: 22, kittyKeyboard: true})
  try {
    const app = runApp(tr.renderer, baseProps({initialUrl: '/tmp/video.mov'}))
    await tr.renderOnce()
    tr.mockInput.pressKey('j')
    await tr.renderOnce()
    const lines = tr.captureCharFrame().split('\n')
    const y = lines.findIndex(line => line.includes('[h] MP4'))
    assert.ok(y >= 0, lines.join('\n'))
    const x = lines[y]!.indexOf('MP4')
    const before = tr.captureSpans()
    await tr.mockMouse.moveTo(x, y)
    await tr.renderOnce()
    assert.notDeepEqual(tr.captureSpans().lines[y], before.lines[y])
    await tr.mockMouse.click(x, y)
    await tr.renderOnce()
    const frame = tr.captureCharFrame()
    for (const hint of [
      '[h] HEVC',
      '[r] Orig',
      '[s] No cap',
      'keeps original',
      '↑↓ choose',
      '↵ optimize',
      'h hevc',
      'r res',
      's size',
      'esc back',
      '^c quit',
      '^t theme:auto',
      '❯ Light',
    ])
      assert.ok(frame.includes(hint), `${hint}\n${frame}`)
    tr.mockInput.pressCtrlC()
    await app
  } finally {
    await tr.dispose()
  }
})

test('picker stacks on resize, controls retention and reports downloaded size and elapsed time', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'snag-done-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'video.mp4')
  await fs.writeFile(file, Buffer.alloc(2048))
  const tr = await createTestRenderer({width: 90, height: 26, kittyKeyboard: true})
  try {
    const app = runApp(tr.renderer, baseProps({initialUrl: 'https://example.com/video'}), {
      ensureYtDlp: async () => 'yt-dlp',
      probe: async () => ({
        infoJson: '{}',
        info: {title: 'A sample', formats: [{format_id: '1', height: 720, vcodec: 'avc1', filesize: 2048}]},
      }),
      download: async () => file,
      addToHistory: () => [],
    })
    const wide = await tr.waitForFrame(f => f.includes('Download'))
    assert.match(wide, /A sample.*720p.*2.0 KB/)
    tr.resize(44, 24)
    await tr.renderOnce()
    const narrow = tr.captureCharFrame()
    assert.match(narrow, /A sample[\s\S]*Download[\s\S]*720p/)
    tr.mockInput.pressKey('k')
    tr.mockInput.pressEnter()
    await tr.renderOnce()
    const lines = tr.captureCharFrame().split('\n')
    const y = lines.findIndex(line => line.includes('keeps original'))
    assert.ok(y >= 0, lines.join('\n'))
    await tr.mockMouse.click(lines[y]!.indexOf('keeps'), y)
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /discards source/)
    tr.mockInput.pressEscape()
    tr.mockInput.pressEnter()
    const done = await tr.waitForFrame(f => f.includes('snagged!'))
    await checkHover(tr, 'snag another')
    assert.match(done, /2\.0 KB · \d+\.\ds elapsed/)
    tr.mockInput.pressCtrlC()
    assert.equal((await app).filepath, file)
  } finally {
    await tr.dispose()
  }
})

test('picking screen supports trim, chapters, subtitles, audio format, and SponsorBlock toggles', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'snag-pick-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'clip.mp4')
  await fs.writeFile(file, Buffer.alloc(1024))

  let capturedOpts: Record<string, unknown> | undefined
  const tr = await createTestRenderer({width: 90, height: 28, kittyKeyboard: true})
  try {
    const app = runApp(tr.renderer, baseProps({initialUrl: 'https://youtube.com/watch?v=abc'}), {
      ensureYtDlp: async () => 'yt-dlp',
      probe: async () => ({
        infoJson: '{}',
        info: {
          title: 'Chaptered Video',
          duration: 180,
          subtitles: {en: [{}], es: [{}]},
          chapters: [
            {title: 'Intro', start_time: 0, end_time: 30},
            {title: 'Main Demo', start_time: 30, end_time: 120},
          ],
          formats: [{format_id: '1', height: 1080, vcodec: 'avc1', filesize: 4096}],
        },
      }),
      download: async opts => {
        capturedOpts = opts as unknown as Record<string, unknown>
        return file
      },
      addHistoryEntry: () => [],
    })

    const frame = await tr.waitForFrame(f => f.includes('Chaptered Video'))
    assert.match(frame, /\[t\] Full/)
    assert.match(frame, /\[s\] Subs: off/)
    assert.match(frame, /\[a\] MP3/)
    assert.match(frame, /\[b\] No SB/)
    assert.match(frame, /\[c\] 2 chapters/)

    // Toggle subtitles -> en, SponsorBlock -> on, audio format -> m4a
    tr.mockInput.pressKey('s')
    tr.mockInput.pressKey('b')
    tr.mockInput.pressKey('a')
    await tr.renderOnce()
    const toggled = tr.captureCharFrame()
    assert.match(toggled, /Subs: en/)
    assert.match(toggled, /\[b\] SponsorBlock/)
    assert.match(toggled, /\[a\] M4A/)
    assert.match(toggled, /audio only\s+m4a/)

    // Open chapters picker and select second chapter ("Main Demo", 30-120s)
    tr.mockInput.pressKey('c')
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /Chapters \(2\)/)
    tr.mockInput.pressKey('j')
    tr.mockInput.pressEnter()
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /\[t\] 0:30–2:00/)

    // Trigger download and verify all flags propagated
    tr.mockInput.pressEnter()
    await tr.waitForFrame(f => f.includes('snagged!'))
    assert.equal(capturedOpts?.subs, 'en')
    assert.equal(capturedOpts?.sponsorBlock, true)
    assert.equal(capturedOpts?.start, 30)
    assert.equal(capturedOpts?.end, 120)

    tr.mockInput.pressCtrlC()
    await app
  } finally {
    await tr.dispose()
  }
})

test('playlist selector toggles items and runs in-TUI batch queue', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'snag-pl-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const downloaded: string[] = []

  const tr = await createTestRenderer({width: 90, height: 28, kittyKeyboard: true})
  try {
    const app = runApp(tr.renderer, baseProps({initialUrl: 'https://www.youtube.com/playlist?list=PL123'}), {
      ensureYtDlp: async () => 'yt-dlp',
      probePlaylist: async () => ({
        title: 'Favorites',
        entries: [
          {id: '1', title: 'First Track', url: 'https://www.youtube.com/watch?v=1', duration: 90},
          {id: '2', title: 'Second Track', url: 'https://www.youtube.com/watch?v=2', duration: 120},
        ],
      }),
      download: async opts => {
        downloaded.push(opts.url)
        const out = path.join(dir, `${downloaded.length}.mp4`)
        await fs.writeFile(out, 'ok')
        return out
      },
      addHistoryEntry: () => [],
    })

    const plFrame = await tr.waitForFrame(f => f.includes('Favorites'))
    assert.match(plFrame, /2\/2 selected/)
    assert.match(plFrame, /\[✓\] First Track/)

    // Deselect first entry with space
    tr.mockInput.pressKey(' ')
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /1\/2 selected/)

    // Confirm to launch in-TUI batch queue
    tr.mockInput.pressEnter()
    const doneFrame = await tr.waitForFrame(f => f.includes('Queue complete'))
    assert.match(doneFrame, /1\/1 snagged/)
    assert.deepEqual(downloaded, ['https://www.youtube.com/watch?v=2'])

    tr.mockInput.pressCtrlC()
    await app
  } finally {
    await tr.dispose()
  }
})

test('preferences panel edits and saves settings, and history drawer filters recent snags', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'snag-prefs-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const prefsFile = path.join(dir, 'preferences.json')
  const historyFile = path.join(dir, 'history.json')
  await fs.writeFile(
    historyFile,
    JSON.stringify([
      {url: 'https://youtu.be/aaa', title: 'Alpha Clip', platform: 'YouTube', downloadedAt: '2027-01-01T00:00:00Z'},
      {url: 'https://x.com/u/status/2', title: 'Beta Post', platform: 'X', downloadedAt: '2027-01-01T00:00:00Z'},
    ]),
  )

  const tr = await createTestRenderer({width: 90, height: 28, kittyKeyboard: true})
  try {
    const app = runApp(tr.renderer, baseProps({preferencesFile: prefsFile, historyFile}))
    await tr.renderOnce()

    // Open preferences via Ctrl+P
    tr.mockInput.pressKey('p', {ctrl: true})
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /Preferences/)

    // Move to Browser cookies (index 1) and press Enter to cycle none -> safari
    tr.mockInput.pressKey('j')
    tr.mockInput.pressEnter()
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /safari/)
    assert.match(tr.captureCharFrame(), /saved preferences/)

    const saved = JSON.parse(await fs.readFile(prefsFile, 'utf8')) as {cookies?: string}
    assert.equal(saved.cookies, 'safari')

    for (let i = 0; i < 4; i++) tr.mockInput.pressKey('k')
    tr.mockInput.pressEnter()
    tr.mockInput.pressKey('j')
    tr.mockInput.pressEnter()
    tr.mockInput.pressKey('j')
    tr.mockInput.pressEnter()
    await tr.renderOnce()
    await tr.mockInput.typeText('http://localhost:8888')
    tr.mockInput.pressEnter()
    const updated = JSON.parse(await fs.readFile(prefsFile, 'utf8'))
    assert.equal(updated.archive, DEFAULT_ARCHIVE_FILE)
    assert.equal(updated.notify, true)
    assert.equal(updated.proxy, 'http://localhost:8888')

    // Esc back to input, then open recent history via Ctrl+R
    tr.mockInput.pressEscape()
    await tr.renderOnce()
    tr.mockInput.pressKey('r', {ctrl: true})
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /Alpha Clip/)
    assert.match(tr.captureCharFrame(), /Beta Post/)

    // Type filter "Beta"
    await tr.mockInput.typeText('Beta')
    await tr.renderOnce()
    const filtered = tr.captureCharFrame()
    assert.match(filtered, /Beta Post/)
    assert.doesNotMatch(filtered, /Alpha Clip/)

    tr.mockInput.pressCtrlC()
    await app
  } finally {
    await tr.dispose()
  }
})

test('preset screen trims local file and extracts audio, and queue retries failed downloads', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'snag-wave2-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const local = path.join(dir, 'clip.mov')
  const audioOut = path.join(dir, 'clip.m4a')
  await fs.writeFile(local, Buffer.alloc(512))
  await fs.writeFile(audioOut, Buffer.alloc(256))

  let extractedArgs: Record<string, unknown> | undefined
  const tr = await createTestRenderer({width: 90, height: 28, kittyKeyboard: true})
  try {
    const app = runApp(tr.renderer, baseProps({initialUrl: local}), {
      extractAudio: async (_input, _ffmpeg, opts) => {
        extractedArgs = opts as unknown as Record<string, unknown>
        return {filepath: audioOut, summary: '256 B · M4A audio · trimmed'}
      },
    })
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /\[t\] Full/)
    assert.match(tr.captureCharFrame(), /Audio \(MP3\)/)

    // Cycle audio format to M4A and set trim 0:05 - 0:20
    tr.mockInput.pressKey('a')
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /Audio \(M4A\)/)

    tr.mockInput.pressKey('t')
    await tr.renderOnce()
    await tr.mockInput.typeText('0:05')
    tr.mockInput.pressTab()
    await tr.renderOnce()
    await tr.mockInput.typeText('0:20')
    tr.mockInput.pressEnter()
    await tr.renderOnce()
    assert.match(tr.captureCharFrame(), /\[t\] 0:05–0:20/)

    // Select Audio (M4A) (last item -> wrap with k)
    tr.mockInput.pressKey('k')
    tr.mockInput.pressEnter()
    const done = await tr.waitForFrame(f => f.includes('snagged!'))
    assert.match(done, /M4A audio · trimmed/)
    assert.equal(extractedArgs?.format, 'm4a')
    assert.equal(extractedArgs?.start, 5)
    assert.equal(extractedArgs?.end, 20)

    tr.mockInput.pressCtrlC()
    await app
  } finally {
    await tr.dispose()
  }

  // Test queue retry on failure
  let attempts = 0
  const tr2 = await createTestRenderer({width: 90, height: 28, kittyKeyboard: true})
  try {
    const app2 = runApp(tr2.renderer, baseProps({initialUrl: 'https://www.youtube.com/playlist?list=PLretry'}), {
      ensureYtDlp: async () => 'yt-dlp',
      probePlaylist: async () => ({
        title: 'Retry List',
        entries: [
          {id: '1', title: 'Flaky Video', url: 'https://www.youtube.com/watch?v=flaky'},
          {id: '2', title: 'Steady Video', url: 'https://www.youtube.com/watch?v=steady'},
        ],
      }),
      download: async opts => {
        if (opts.url.includes('flaky') && attempts++ === 0) throw new Error('network hiccup')
        const out = path.join(dir, `${opts.url.includes('flaky') ? 'flaky' : 'steady'}.mp4`)
        await fs.writeFile(out, 'ok')
        return out
      },
      addHistoryEntry: () => [],
    })
    await tr2.waitForFrame(f => f.includes('Retry List'))
    tr2.mockInput.pressEnter()
    const partial = await tr2.waitForFrame(f => f.includes('1/2 snagged'))
    assert.match(partial, /1 failed/)
    assert.match(partial, /r retry failed/)

    // Press r to retry failed item
    tr2.mockInput.pressKey('r')
    const retried = await tr2.waitForFrame(f => f.includes('2/2 snagged'))
    assert.match(retried, /Queue complete · 2\/2 snagged/)

    tr2.mockInput.pressCtrlC()
    await app2
  } finally {
    await tr2.dispose()
  }
})

for (const mode of ['transcript', 'thumbnail', 'split', 'skip']) {
  test(`picker retries with cookies and handles ${mode}`, async () => {
    const tr = await createTestRenderer({width: 96, height: 34, kittyKeyboard: true})
    try {
      const props = baseProps({initialUrl: 'https://example.com/video'})
      Object.assign(props.options, {
        cookies: 'safari',
        proxy: 'http://localhost:8888',
        archive: '/tmp/archive',
        notify: true,
      })
      const probes: unknown[] = []
      const notices: string[] = []
      let received: unknown
      const app = runApp(tr.renderer, props, {
        ensureYtDlp: async () => 'yt-dlp',
        findFfmpeg: async () => 'ffmpeg',
        probe: async (_bin, _url, _signal, opts) => {
          probes.push(opts)
          if (probes.length === 1) throw new Error('Sign in to confirm your age')
          return {
            infoJson: '{}',
            info: {
              title: 'Example video',
              formats: [{format_id: '1', height: 720, vcodec: 'avc1'}],
              chapters: [
                {title: 'Intro', start_time: 0, end_time: 10},
                {title: 'End', start_time: 10, end_time: 20},
              ],
            },
          }
        },
        downloadAll: async opts => {
          received = opts
          return mode === 'skip' ? [] : ['one.mp4', 'two.mp4']
        },
        downloadTranscript: async opts => {
          received = opts
          return ['sub.srt']
        },
        downloadThumbnail: async opts => {
          received = opts
          return 'thumb.png'
        },
        sendNotification: opts => {
          notices.push(opts.body)
          return true
        },
        addToHistory: () => [],
      })
      await tr.waitForFrame(f => f.includes('retry with chrome cookies'))
      tr.mockInput.pressKey('k')
      await tr.waitForFrame(f => f.includes('Example video'))
      assert.deepEqual(probes[1], {cookies: 'chrome', proxy: props.options.proxy})
      if (mode === 'transcript' || mode === 'thumbnail') {
        tr.mockInput.pressKey('x')
        for (let i = 0; i < (mode === 'transcript' ? 4 : 3); i++) tr.mockInput.pressKey('k')
      } else if (mode === 'split') tr.mockInput.pressKey('p')
      tr.mockInput.pressEnter()
      const done = await tr.waitForFrame(f => f.includes('snagged!') || f.includes('archive · skipped'))
      assert.match(
        done,
        {transcript: /sub\.srt/, thumbnail: /thumb\.png/, split: /Saved 2 chapters/, skip: /archive · skipped/}[mode]!,
      )
      assert.partialDeepStrictEqual(received, {
        cookies: 'chrome',
        proxy: props.options.proxy,
        ...(mode === 'transcript'
          ? {format: 'srt'}
          : mode === 'split'
            ? {archive: '/tmp/archive', splitChapters: true}
            : {}),
      })
      assert.equal(notices.length, 1)
      tr.mockInput.pressCtrlC()
      await app
    } finally {
      await tr.dispose()
    }
  })
}

for (const mode of ['video', 'frame', 'gif']) {
  test(`preset forwards ${mode} options`, async () => {
    const tr = await createTestRenderer({width: 90, height: 30, kittyKeyboard: true})
    try {
      let received: unknown
      const app = runApp(tr.renderer, baseProps({initialUrl: '/tmp/example.mov', start: 5}), {
        findFfmpeg: async () => 'ffmpeg',
        optimize: async (_file, _bin, _preset, opts) => {
          received = opts
          return {filepath: 'video.mp4', summary: 'video'}
        },
        extractFrame: async (_file, _bin, opts) => {
          received = opts
          return {filepath: 'still.png', summary: 'frame'}
        },
        exportGif: async (_file, _bin, opts) => {
          received = opts
          return {filepath: 'clip.gif', summary: 'gif'}
        },
      })
      await tr.renderOnce()
      for (const key of ['f', 'm', 'g']) tr.mockInput.pressKey(key)
      await tr.renderOnce()
      assert.match(tr.captureCharFrame(), /30fps[\s\S]*Muted[\s\S]*720px · 20fps/)
      for (let i = 0; i < (mode === 'video' ? 0 : mode === 'frame' ? 2 : 3); i++) tr.mockInput.pressKey('k')
      tr.mockInput.pressEnter()
      await tr.waitForFrame(f => f.includes('snagged!'))
      assert.partialDeepStrictEqual(received, {
        start: 5,
        ...(mode === 'video' ? {fps: 30, mute: true} : mode === 'gif' ? {width: 720, fps: 20} : {}),
      })
      tr.mockInput.pressCtrlC()
      await app
    } finally {
      await tr.dispose()
    }
  })
}

test('auth retry resumes the selected download without stale metadata', async () => {
  const tr = await createTestRenderer({width: 90, height: 30, kittyKeyboard: true})
  try {
    const props = baseProps({initialUrl: 'https://example.com/video'})
    props.options.cookies = 'edge'
    const attempts: unknown[] = []
    const app = runApp(tr.renderer, props, {
      ensureYtDlp: async () => 'yt-dlp',
      findFfmpeg: async () => 'ffmpeg',
      probe: async () => ({
        infoJson: '{}',
        info: {title: 'Private clip', formats: [{format_id: '1', height: 720, vcodec: 'avc1'}]},
      }),
      download: async opts => {
        attempts.push([opts.cookies, opts.infoJson])
        if (opts.cookies !== 'safari') throw new Error('login required')
        return 'clip.mp4'
      },
      addToHistory: () => [],
    })
    await tr.waitForFrame(f => f.includes('Private clip'))
    tr.mockInput.pressEnter()
    const lines = (await tr.waitForFrame(f => f.includes('retry with safari cookies'))).split('\n')
    const y = lines.findIndex(line => line.includes('retry with safari cookies'))
    await tr.mockMouse.click(lines[y]!.indexOf('safari'), y)
    await tr.waitForFrame(f => f.includes('snagged!'))
    assert.deepEqual(attempts, [
      ['edge', '{}'],
      ['edge', undefined],
      ['safari', undefined],
    ])
    tr.mockInput.pressCtrlC()
    await app
  } finally {
    await tr.dispose()
  }
})
