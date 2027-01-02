import assert from 'node:assert/strict'
import test from 'node:test'
import {isThemeMode, nextThemeMode, themeFor} from '../theme.js'
import {parseArgs} from './args.js'

test('parses a url and a spaced theme option without confusing the value for the url', () => {
  assert.deepEqual(parseArgs(['--theme', 'light', 'https://example.com/video']), {
    help: false,
    version: false,
    themeMode: 'light',
    initialUrl: 'https://example.com/video',
  })
})

test('parses an equals-style theme option after the url', () => {
  assert.deepEqual(parseArgs(['https://example.com/video', '--theme=dark']), {
    help: false,
    version: false,
    themeMode: 'dark',
    initialUrl: 'https://example.com/video',
  })
})

test('rejects missing, invalid, and unknown options', () => {
  assert.match(parseArgs(['--theme']).error ?? '', /needs a value/)
  assert.match(parseArgs(['--theme', 'sepia']).error ?? '', /unknown theme/)
  assert.match(parseArgs(['--wat']).error ?? '', /unknown option/)
  assert.match(parseArgs(['one', 'two']).error ?? '', /HTTP/)
})

test('recognizes only supported modes and cycles through all of them', () => {
  assert.equal(isThemeMode('auto'), true)
  assert.equal(isThemeMode('light'), true)
  assert.equal(isThemeMode('dark'), true)
  assert.equal(isThemeMode('sepia'), false)
  assert.equal(nextThemeMode('auto'), 'light')
  assert.equal(nextThemeMode('light'), 'dark')
  assert.equal(nextThemeMode('dark'), 'auto')
})

test('auto delegates to terminal colors while forced modes own the full surface', () => {
  assert.deepEqual(themeFor('auto'), {
    mode: 'auto',
    success: '#29975b',
    error: '#d64d50',
    warning: '#ba851b',
    accent: '#398acb',
    primary: undefined,
    gray: undefined,
    dark: undefined,
    background: undefined,
    dimSecondary: true,
    inverseButton: true,
  })

  assert.equal(themeFor('light').background, '#ffffff')
  assert.equal(themeFor('light').primary, '#18181b')
  assert.equal(themeFor('dark').background, '#18181b')
  assert.equal(themeFor('dark').primary, '#ffffff')
})

test('batch arguments support pasted lists and reject conflicting formats', () => {
  const urls = ['https://example.org/a', 'https://example.org/b']
  assert.deepEqual(parseArgs([urls.join('\n'), '--1080p']).urls, urls)
  assert.equal(parseArgs(['--1080p', ...urls]).height, 1080)
  assert.equal(parseArgs(['--best']).height, 0)
  assert.ok(parseArgs(['--audio', '--original']).error)
  assert.ok(parseArgs(['--audio', '--720p']).error)
  assert.ok(parseArgs(['--output']).error)
  assert.ok(parseArgs(['--update', ...urls]).error)
})

test('parses --cookies and --playlist options', () => {
  const url = 'https://example.org/watch?v=1&list=abc'
  assert.equal(parseArgs(['--cookies', 'safari', url]).cookies, 'safari')
  assert.equal(parseArgs(['--cookies=chrome:Default', url]).cookies, 'chrome:Default')
  assert.equal(parseArgs(['--playlist', url]).playlist, true)
  assert.equal(parseArgs(['--playlist', url]).direct, true)
  assert.ok(parseArgs(['--cookies']).error)
  assert.ok(parseArgs(['--cookies=']).error)
  assert.ok(parseArgs(['--cookies', '--best']).error)
})

test('parses --output=, --start, --end, --subs, --no-keep-original, and --concurrency', () => {
  const url = 'https://example.org/watch?v=1'
  assert.equal(parseArgs(['--output=/tmp/out', url]).output, '/tmp/out')
  assert.ok(parseArgs(['--output=']).error)
  assert.equal(parseArgs(['--start', '1:30', '--end', '2:45', url]).start, 90)
  assert.equal(parseArgs(['--start=15', '--end=0:01:00', url]).end, 60)
  assert.ok(parseArgs(['--start', '2:00', '--end', '1:00', url]).error)
  assert.ok(parseArgs(['--start', 'bad', url]).error)
  assert.ok(parseArgs(['--end', '0', url]).error)
  assert.equal(parseArgs(['--subs', url]).subs, true)
  assert.equal(parseArgs(['--subs=en,es', url]).subs, 'en,es')
  assert.ok(parseArgs(['--subs=', url]).error)
  assert.equal(parseArgs(['--no-keep-original', '--optimize', url]).keepOriginal, false)
  assert.equal(parseArgs(['--concurrency', '4', url]).concurrency, 4)
  assert.equal(parseArgs(['--concurrency=2', url]).concurrency, 2)
  assert.ok(parseArgs(['--concurrency', '0', url]).error)
  assert.ok(parseArgs(['--concurrency', '99', url]).error)
})

test('supports -- end-of-options for filenames starting with a dash', () => {
  const parsed = parseArgs(['--optimize', '--', '-clip.mp4'])
  assert.equal(parsed.error, undefined)
  assert.equal(parsed.optimize, 'balanced')
  assert.equal(parsed.initialUrl, '-clip.mp4')
})

test('parses --gif, --audio-format, and --sponsorblock flags', () => {
  const gifArgs = parseArgs(['--gif', 'https://youtu.be/abc'])
  assert.equal(gifArgs.gif, true)
  assert.equal(gifArgs.direct, true)

  const flacArgs = parseArgs(['--audio-format', 'flac', 'https://youtu.be/abc'])
  assert.equal(flacArgs.audioFormat, 'flac')
  assert.equal(flacArgs.format, 'audio')
  assert.equal(flacArgs.direct, true)

  assert.match(parseArgs(['--audio-format', 'ogg']).error ?? '', /mp3, m4a, wav, or flac/)

  const sbArgs = parseArgs(['--sponsorblock', 'https://youtu.be/abc'])
  assert.equal(sbArgs.sponsorBlock, true)
  assert.equal(parseArgs(['--no-sponsorblock', 'https://youtu.be/abc']).sponsorBlock, false)

  const metaArgs = parseArgs([
    '--embed-meta',
    '--limit-rate',
    '5M',
    '--template=%(title)s.%(ext)s',
    'https://youtu.be/abc',
  ])
  assert.equal(metaArgs.embedMeta, true)
  assert.equal(metaArgs.limitRate, '5M')
  assert.equal(metaArgs.template, '%(title)s.%(ext)s')
  assert.equal(parseArgs(['--no-embed-meta', 'https://youtu.be/abc']).embedMeta, false)
  assert.match(parseArgs(['--limit-rate', 'fast']).error ?? '', /5M or 500K/)
})

test('parses v0.6 flags: proxy, archive, transcript, thumbnail, split-chapters, json, dry-run, notify, fps, mute, gif controls, completions', () => {
  const url = 'https://youtu.be/abc'
  assert.equal(parseArgs(['--proxy', 'http://127.0.0.1:8080', url]).proxy, 'http://127.0.0.1:8080')
  assert.equal(parseArgs(['--proxy=socks5://localhost:1080', url]).proxy, 'socks5://localhost:1080')
  assert.equal(parseArgs(['--proxy', 'none', '--save']).proxy, 'none')
  assert.ok(parseArgs(['--proxy', 'not-a-url', url]).error)

  assert.equal(parseArgs(['--archive', url]).archive, true)
  assert.equal(parseArgs(['--archive=/tmp/a.txt', url]).archive, '/tmp/a.txt')
  assert.equal(parseArgs(['--no-archive', url]).archive, false)

  assert.equal(parseArgs(['--transcript', url]).transcript, 'txt')
  assert.equal(parseArgs(['--transcript=srt', url]).transcript, 'srt')
  assert.equal(parseArgs(['--transcript=vtt', url]).direct, true)
  assert.ok(parseArgs(['--transcript=pdf', url]).error)

  assert.equal(parseArgs(['--thumbnail', url]).thumbnail, true)
  assert.equal(parseArgs(['--split-chapters', url]).splitChapters, true)
  assert.equal(parseArgs(['--json', url]).json, true)
  assert.equal(parseArgs(['--dry-run', url]).dryRun, true)
  assert.equal(parseArgs(['--info', url]).dryRun, true)
  assert.equal(parseArgs(['--notify', url]).notify, true)
  assert.equal(parseArgs(['--no-notify', url]).notify, false)

  const opt = parseArgs(['--fps', '30', '--mute', url])
  assert.equal(opt.fps, 30)
  assert.equal(opt.mute, true)
  assert.equal(opt.optimize, 'balanced')
  assert.ok(parseArgs(['--fps', '240', url]).error)

  const gif = parseArgs(['--gif-fps', '20', '--gif-width=640', url])
  assert.equal(gif.gif, true)
  assert.equal(gif.gifFps, 20)
  assert.equal(gif.gifWidth, 640)
  assert.ok(parseArgs(['--gif-fps', '60', url]).error)
  assert.ok(parseArgs(['--gif-width', '32', url]).error)

  const comp = parseArgs(['--completions', 'zsh'])
  assert.equal(comp.command, 'completions')
  assert.equal(comp.completions, 'zsh')
  assert.ok(parseArgs(['--completions', 'zsh', url]).error)
  assert.ok(parseArgs(['--completions', 'tcsh']).error)
})
