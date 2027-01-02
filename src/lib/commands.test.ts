import assert from 'node:assert/strict'
import type {execFileSync} from 'node:child_process'
import type fs from 'node:fs/promises'
import test, {describe} from 'node:test'
import {type BatchDeps, batch, conversionLabel, doctor} from './commands.js'
import type {OptimizeOptions, optimize} from './optimize.js'
import type {preferences} from './options.js'

type OptimizeResult = Awaited<ReturnType<typeof optimize>>

const baseOptions: ReturnType<typeof preferences> = {
  output: '/tmp/out',
  format: 'mp4',
  height: 0,
}

describe('conversionLabel', () => {
  test('formats speed with and without eta', () => {
    assert.equal(conversionLabel({fraction: 0.5, speed: 2.34, eta: 0}), 'converting · 2.3×')
    assert.equal(conversionLabel({fraction: 0.5, speed: 1.5, eta: 90}), 'converting · 1.5× · 1:30 left')
  })
})

describe('doctor', () => {
  test('prints versions and VideoToolbox encoders on darwin', async () => {
    const logs: string[] = []
    const stubExec = ((file: string, args: readonly string[]) => {
      if (file === '/bin/yt-dlp' && args[0] === '--version') return '2026.12.01\n'
      if (file === '/bin/ffmpeg' && args[0] === '-version') return 'ffmpeg version 7.1\nextra line\n'
      if (file === '/bin/ffmpeg' && args.includes('-encoders')) return ' V....D h264_videotoolbox\n'
      throw new Error(`unexpected exec: ${file} ${args.join(' ')}`)
    }) as unknown as typeof execFileSync

    await doctor({
      findFfmpeg: async () => '/bin/ffmpeg',
      ensureYtDlp: async () => '/bin/yt-dlp',
      execFileSync: stubExec,
      log: (...args) => logs.push(args.join(' ')),
      error: () => {},
      platform: 'darwin',
    })

    assert.ok(logs.some(line => line.startsWith('Node ')))
    assert.ok(logs.some(line => line.startsWith('CLI ')))
    assert.ok(logs.includes('/bin/yt-dlp 2026.12.01'))
    assert.ok(logs.includes('/bin/ffmpeg ffmpeg version 7.1'))
    assert.ok(logs.includes('VideoToolbox H.264 encoder listed: true'))
    assert.ok(logs.includes('VideoToolbox HEVC encoder listed: false'))
  })

  test('skips VideoToolbox checks on non-darwin platforms', async () => {
    const logs: string[] = []
    const stubExec = ((file: string, args: readonly string[]) => {
      if (file === '/bin/yt-dlp') return '2026.12.01\n'
      if (file === '/bin/ffmpeg' && args[0] === '-version') return 'ffmpeg version 7.1\n'
      throw new Error(`unexpected exec: ${file} ${args.join(' ')}`)
    }) as unknown as typeof execFileSync

    await doctor({
      findFfmpeg: async () => '/bin/ffmpeg',
      ensureYtDlp: async () => '/bin/yt-dlp',
      execFileSync: stubExec,
      log: (...args) => logs.push(args.join(' ')),
      error: () => {},
      platform: 'linux',
    })

    assert.ok(!logs.some(line => line.includes('VideoToolbox')))
  })

  test('throws when FFmpeg is missing', async () => {
    const stubExec = (() => '2026.12.01\n') as unknown as typeof execFileSync
    await assert.rejects(
      doctor({
        findFfmpeg: async () => undefined,
        ensureYtDlp: async () => '/bin/yt-dlp',
        execFileSync: stubExec,
        log: () => {},
        error: () => {},
      }),
      /Missing FFmpeg/,
    )
  })
})

describe('batch', () => {
  test('runs items in parallel and prefixes summaries and errors with index and URL context', async t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    const logs: string[] = []
    const errors: string[] = []
    let active = 0
    let maxActive = 0

    const deps: BatchDeps = {
      findFfmpeg: async () => '/bin/ffmpeg',
      ensureYtDlp: async () => '/bin/yt-dlp',
      addToHistory: () => [],
      downloadAll: async req => {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(resolve => setTimeout(resolve, 20))
        active--
        if (req.url.includes('fail')) throw new Error('network timeout')
        return [`/tmp/out/${req.url.split('/').pop()}.mp4`]
      },
      optimize: async (file): Promise<OptimizeResult> => ({
        filepath: file.replace('.mp4', '.optimized.mp4'),
        summary: '10 MB → 4 MB (-60%)',
      }),
      rm: (async () => {}) as unknown as typeof fs.rm,
      log: (...args) => logs.push(args.join(' ')),
      error: (...args) => errors.push(args.join(' ')),
    }

    await batch(
      ['https://example.com/a', 'https://example.com/fail', 'https://example.com/c'],
      baseOptions,
      {optimize: 'balanced', concurrency: 3},
      deps,
    )

    assert.ok(maxActive >= 2, `expected parallel execution, saw maxActive=${maxActive}`)
    assert.equal(process.exitCode, 1)
    assert.deepEqual(logs.sort(), ['/tmp/out/a.optimized.mp4', '/tmp/out/c.optimized.mp4'])
    assert.ok(errors.some(line => line.includes('[1/3] https://example.com/a: 10 MB → 4 MB (-60%)')))
    assert.ok(errors.some(line => line.includes('[2/3] https://example.com/fail: network timeout')))
    assert.ok(errors.some(line => line.includes('[3/3] https://example.com/c: 10 MB → 4 MB (-60%)')))
  })

  test('removes downloaded source when keepOriginal is false, but keeps local files and identical paths', async () => {
    const removed: string[] = []
    const deps: BatchDeps = {
      findFfmpeg: async () => '/bin/ffmpeg',
      ensureYtDlp: async () => '/bin/yt-dlp',
      addToHistory: () => [],
      localFile: input => input,
      downloadAll: async req => [req.url.includes('same') ? '/tmp/out/same.mp4' : '/tmp/out/remote.mp4'],
      optimize: async (file): Promise<OptimizeResult> => ({
        filepath: file.includes('same') ? file : file.replace('.mp4', '.optimized.mp4'),
        summary: 'done',
      }),
      rm: (async (target: string) => {
        removed.push(target)
      }) as unknown as typeof fs.rm,
      log: () => {},
      error: () => {},
    }

    await batch(
      ['https://example.com/remote', 'https://example.com/same', '/tmp/local.mp4'],
      baseOptions,
      {optimize: 'light', keepOriginal: false},
      deps,
    )

    assert.deepEqual(removed, ['/tmp/out/remote.mp4'])
  })

  test('handles mixed URL and local file inputs with proper trim/subs forwarding', async () => {
    const historyAdded: string[] = []
    const downloadCalls: Array<{url: string; start?: number; end?: number; subs?: boolean | string}> = []
    const optimizeCalls: Array<{file: string; opts: OptimizeOptions}> = []
    const logs: string[] = []

    const deps: BatchDeps = {
      findFfmpeg: async () => '/bin/ffmpeg',
      ensureYtDlp: async () => '/bin/yt-dlp',
      addToHistory: url => {
        historyAdded.push(url)
        return historyAdded
      },
      localFile: input => `/resolved/${input}`,
      downloadAll: async req => {
        downloadCalls.push({url: req.url, start: req.start, end: req.end, subs: req.subs})
        return ['/tmp/out/video.mp4']
      },
      optimize: async (file, _ffmpeg, _preset, opts): Promise<OptimizeResult> => {
        optimizeCalls.push({file, opts})
        return {filepath: `${file}.opt.mp4`, summary: 'ok'}
      },
      log: (...args) => logs.push(args.join(' ')),
      error: () => {},
    }

    await batch(
      ['https://example.com/v1', 'clip.mov'],
      baseOptions,
      {optimize: 'maximum', start: 10, end: 30, subs: 'en'},
      deps,
    )

    assert.deepEqual(historyAdded, ['https://example.com/v1'])
    assert.deepEqual(downloadCalls, [{url: 'https://example.com/v1', start: 10, end: 30, subs: 'en'}])
    assert.equal(optimizeCalls.length, 2)
    // Remote download: yt-dlp already trimmed, so start/end are undefined for optimize
    assert.equal(optimizeCalls[0]!.file, '/tmp/out/video.mp4')
    assert.equal(optimizeCalls[0]!.opts.start, undefined)
    assert.equal(optimizeCalls[0]!.opts.end, undefined)
    assert.equal(optimizeCalls[0]!.opts.subs, true)
    // Local file: start/end are forwarded to optimize
    assert.equal(optimizeCalls[1]!.file, '/resolved/clip.mov')
    assert.equal(optimizeCalls[1]!.opts.start, 10)
    assert.equal(optimizeCalls[1]!.opts.end, 30)
    assert.equal(optimizeCalls[1]!.opts.subs, true)
    assert.deepEqual(logs, ['/tmp/out/video.mp4.opt.mp4', '/resolved/clip.mov.opt.mp4'])
  })

  test('prints downloaded paths directly when optimize is not set for remote URLs', async () => {
    const logs: string[] = []
    let optimizeCalled = false
    await batch(
      ['https://example.com/v1'],
      baseOptions,
      {},
      {
        findFfmpeg: async () => '/bin/ffmpeg',
        ensureYtDlp: async () => '/bin/yt-dlp',
        addToHistory: () => [],
        downloadAll: async () => ['/tmp/out/v1.mp4'],
        optimize: async () => {
          optimizeCalled = true
          throw new Error('should not be called')
        },
        log: (...args) => logs.push(args.join(' ')),
        error: () => {},
      },
    )
    assert.equal(optimizeCalled, false)
    assert.deepEqual(logs, ['/tmp/out/v1.mp4'])
  })

  test('throws when FFmpeg is missing', async () => {
    await assert.rejects(
      batch(['https://example.com/v1'], baseOptions, {}, {findFfmpeg: async () => undefined}),
      /Missing FFmpeg/,
    )
  })

  test('supports --dry-run with --json output without downloading', async () => {
    const logs: string[] = []
    await batch(
      ['https://youtu.be/abc'],
      baseOptions,
      {dryRun: true, json: true},
      {
        findFfmpeg: async () => undefined,
        ensureYtDlp: async () => '/bin/yt-dlp',
        probe: async () => ({
          info: {
            title: 'Demo Video',
            uploader: 'Creator',
            duration: 95,
            formats: [{format_id: '137', vcodec: 'avc1', height: 1080, ext: 'mp4'}],
            chapters: [{title: 'Intro', start_time: 0, end_time: 30}],
            subtitles: {en: []},
          },
          infoJson: '{}',
        }),
        log: (...args) => logs.push(args.join(' ')),
        error: () => {},
      },
    )
    const parsed = JSON.parse(logs.join('\n'))
    assert.equal(parsed.ok, true)
    assert.equal(parsed.items.length, 1)
    assert.equal(parsed.items[0].status, 'dry-run')
    assert.equal(parsed.items[0].info.title, 'Demo Video')
    assert.deepEqual(parsed.items[0].info.subtitles, ['en'])
  })

  test('supports --transcript, --thumbnail, --archive skip, and --notify', async () => {
    const logs: string[] = []
    const notified: Array<{title: string; body: string}> = []
    await batch(
      ['https://youtu.be/abc'],
      baseOptions,
      {transcript: 'txt', notify: true},
      {
        findFfmpeg: async () => undefined,
        ensureYtDlp: async () => '/bin/yt-dlp',
        addToHistory: () => [],
        downloadTranscript: async () => ['/tmp/out/demo.en.txt'],
        sendNotification: opts => {
          notified.push({title: opts.title, body: opts.body})
          return true
        },
        log: (...args) => logs.push(args.join(' ')),
        error: () => {},
      },
    )
    assert.deepEqual(logs, ['/tmp/out/demo.en.txt'])
    assert.equal(notified.length, 1)
    assert.ok(notified[0]!.body.includes('demo.en.txt'))

    const thumbLogs: string[] = []
    await batch(
      ['https://youtu.be/abc'],
      baseOptions,
      {thumbnail: true, json: true},
      {
        findFfmpeg: async () => '/bin/ffmpeg',
        ensureYtDlp: async () => '/bin/yt-dlp',
        addToHistory: () => [],
        downloadThumbnail: async () => ['/tmp/out/demo.png'][0]!,
        log: (...args) => thumbLogs.push(args.join(' ')),
        error: () => {},
      },
    )
    assert.equal(JSON.parse(thumbLogs.join('\n')).items[0].files[0], '/tmp/out/demo.png')

    const skipLogs: string[] = []
    await batch(
      ['https://youtu.be/abc'],
      baseOptions,
      {archive: '/tmp/archive.txt', json: true},
      {
        findFfmpeg: async () => '/bin/ffmpeg',
        ensureYtDlp: async () => '/bin/yt-dlp',
        downloadAll: async () => [],
        log: (...args) => skipLogs.push(args.join(' ')),
        error: () => {},
      },
    )
    assert.equal(JSON.parse(skipLogs.join('\n')).items[0].status, 'skipped')
  })
})
