import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import type {Outcome} from './app.js'
import {parseArgs} from './lib/args.js'
import {readClipboard} from './lib/clipboard.js'
import {batch, doctor} from './lib/commands.js'
import {preferences} from './lib/options.js'
import {isProbablyUrl} from './lib/platforms.js'
import {updateYtDlp} from './lib/ytdlp.js'

// read at runtime from the shipped package.json so npm version bumps
// can't drift from a hardcoded constant
const VERSION: string = createRequire(import.meta.url)('../package.json').version

const HELP = `
  yoinks — yoink any video. paste. yoink. done.

  Usage
    $ yoinks [url or file]
    $ yoinks --optimize "My video.mov" --720p
    $ yoinks --optimize --preset maximum https://example.com/video.mp4

  Examples
    $ yoinks https://youtu.be/dQw4w9WgXcQ
    $ yoinks https://x.com/user/status/123456
    $ yoinks                 (prompts for a url)

  Options
    --theme <mode>       use auto, light, or dark for this run
    -h, --help           show this help
    -v, --version        show version

    --optimize           compress files or downloads, keeping originals
    --preset NAME        light, balanced (default), or maximum (implies --optimize)
    --hevc               use HEVC (H.265) for smaller optimized MP4s (implies --optimize)
    --max-size SIZE      enforce a maximum file size like 25MB (implies --optimize)
    --no-keep-original   remove downloaded source after optimizing a URL
    --start TIME         trim start (e.g. 15, 1:30, 0:01:30)
    --end TIME           trim end (e.g. 45, 2:00, 0:02:00)
    --subs[=LANGS]       download and embed subtitles (e.g. --subs or --subs=en,es)
    --best               best available resolution
    --1080p              cap height (also --720p, --2160p, etc.)
    --mp4                QuickTime-compatible video (default)
    --original           keep source codecs
    --audio              MP3 only
    --output DIR         destination (default ~/Downloads)
    --cookies NAME       read browser cookies (safari, chrome, firefox, or none)
    --playlist           download an entire playlist instead of a single video
    --concurrency N      parallel batch downloads (1-16, default 1)
    --save               remember output, format, resolution, cookies, preset, and theme
    --doctor             check dependencies and paths
    --update             update spidercam/yoinks and yt-dlp

  Pass multiple URLs for sequential downloads, or pipe one URL per line.
  A format or quality flag with a URL skips the picker.
  Powered by yt-dlp — YouTube, X, Instagram, Threads, TikTok & 1800+ sites.
`

const args = parseArgs(process.argv.slice(2))

if (args.error) {
  console.error(`yoinks: ${args.error}\nTry “yoinks --help” for usage.`)
  process.exit(1)
}

if (args.help) {
  console.log(HELP)
  process.exit(0)
}

if (args.version) {
  console.log('spidercam/yoinks', VERSION)
  process.exit(0)
}

async function run() {
  if (args.command === 'doctor') {
    console.log('spidercam/yoinks', VERSION)
    return doctor()
  }
  if (args.command === 'update') {
    const script = fileURLToPath(new URL('../install.sh', import.meta.url))
    if (path.basename(path.dirname(path.dirname(script))) !== 'node_modules')
      throw new Error('Use install.sh to install from a source checkout.')
    const parent = path.resolve(path.dirname(script), '../..')
    const prefix = path.basename(parent) === 'lib' ? path.dirname(parent) : parent
    execFileSync('sh', [script], {stdio: 'inherit', env: {...process.env, YOINKS_PREFIX: prefix}})
    await updateYtDlp(console.log)
    return
  }
  const options = preferences(args)
  if (!args.initialUrl && args.save) {
    console.log('Saved preferences', options)
    return
  }
  const optimizeOptions = {
    output: options.output,
    height: args.height ?? 0,
    hevc: args.hevc,
    maxSize: args.maxSize,
    start: args.start,
    end: args.end,
    subs: Boolean(args.subs),
  }
  const activeOptimize = args.optimize ? (args.preset ?? options.preset ?? args.optimize) : undefined
  const urls = args.urls ?? (args.initialUrl ? [args.initialUrl] : [])
  if (!process.stdin.isTTY && !urls.length) {
    let input = ''
    for await (const chunk of process.stdin) input += chunk
    urls.push(...input.split(args.optimize ? /\r?\n/ : /\s+/).filter(Boolean))
    if (!urls.length || (!args.optimize && !urls.every(isProbablyUrl)))
      throw new Error('Expected HTTP(S) URLs on stdin.')
  }
  const batchOpts = {
    playlist: args.playlist,
    optimize: activeOptimize,
    optimizeOptions,
    subs: args.subs,
    start: args.start,
    end: args.end,
    keepOriginal: args.keepOriginal,
    concurrency: args.concurrency,
  }
  if (urls.length && (args.direct || urls.length > 1 || !process.stdin.isTTY || !process.stdout.isTTY)) {
    return batch(urls, options, batchOpts)
  }
  const initialUrl = args.initialUrl
  const initialThemeMode = args.themeMode ?? options.theme ?? 'auto'

  const isTTY = Boolean(process.stdout.isTTY)

  // no url given — offer the clipboard url (⇥ to paste) when it already holds one
  let clipboardUrl: string | undefined
  if (!initialUrl && isTTY) {
    const clipped = readClipboard().trim()
    // reject multi-line clipboard content — new URL() silently strips newlines
    if (clipped && !/\s/.test(clipped) && isProbablyUrl(clipped)) clipboardUrl = clipped
  }
  const enterAltScreen = () => process.stdout.write('\x1b[?1049h\x1b[H')
  // also switch mouse tracking off — a crash can skip React effect cleanup
  const leaveAltScreen = () => process.stdout.write('\x1b[?1006l\x1b[?1000l\x1b[?1049l')

  if (isTTY) {
    enterAltScreen()
    process.on('exit', leaveAltScreen)
    // restore the terminal BEFORE a crash prints, or the stack trace is
    // wiped along with the alternate screen and the app looks like it
    // silently quit
    for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
      process.on(event, (error: unknown) => {
        leaveAltScreen()
        console.error(error)
        process.exit(1)
      })
    }
  }

  const [{render}, {createElement}, {App}, {captureFrames}] = await Promise.all([
    import('ink'),
    import('react'),
    import('./app.js'),
    import('./lib/click-map.js'),
  ])

  let outcome: Outcome = {}
  const {waitUntilExit} = render(
    createElement(App, {
      options,
      optimizeOptions,
      defaultPreset: args.preset ?? options.preset,
      autoOptimize: Boolean(activeOptimize),
      subs: args.subs,
      start: args.start,
      end: args.end,
      keepOriginal: args.keepOriginal,
      initialUrl,
      clipboardUrl,
      initialThemeMode,
      onOutcome: (result: Outcome) => {
        outcome = result
      },
    }),
    // keep a copy of every frame so clicks can be hit-tested against it
    {stdout: captureFrames(process.stdout)},
  )

  await waitUntilExit()

  if (isTTY) leaveAltScreen()
  if (outcome.urls) return batch(outcome.urls, options, batchOpts)
  if (outcome.filepath) {
    if (outcome.summary) console.error(outcome.summary)
    console.log(`✓ yoinked → ${outcome.filepath}`)
  }
}

await run().catch(error => {
  console.error('yoinks:', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
