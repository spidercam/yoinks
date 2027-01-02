import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import type {Outcome} from './app.js'
import {parseArgs} from './lib/args.js'
import {batch, doctor} from './lib/commands.js'
import {preferences} from './lib/options.js'
import {isProbablyUrl} from './lib/platforms.js'
import {updateYtDlp} from './lib/ytdlp.js'

// read at runtime from the shipped package.json so npm version bumps
// can't drift from a hardcoded constant
const VERSION: string = createRequire(import.meta.url)('../package.json').version

const HELP = `
  snag — snag any video. paste. snag. done.

  Usage
    $ snag [url or file]
    $ snag --optimize "My video.mov" --720p
    $ snag --optimize --preset maximum https://example.com/video.mp4

  Examples
    $ snag https://youtu.be/dQw4w9WgXcQ
    $ snag https://x.com/user/status/123456
    $ snag                 (prompts for a url)

  Options
    --theme <mode>       use auto, light, or dark for this run
    -h, --help           show this help
    -v, --version        show version

    --optimize           compress files or downloads, keeping originals
    --preset NAME        light, balanced (default), or maximum (implies --optimize)
    --hevc               use HEVC (H.265) for smaller optimized MP4s (implies --optimize)
    --max-size SIZE      enforce a maximum file size like 25MB (implies --optimize)
    --gif                export video or clip as an animated GIF
    --no-keep-original   remove downloaded source after optimizing a URL
    --start TIME         trim start (e.g. 15, 1:30, 0:01:30)
    --end TIME           trim end (e.g. 45, 2:00, 0:02:00)
    --subs[=LANGS]       download and embed subtitles (e.g. --subs or --subs=en,es)
    --sponsorblock       remove SponsorBlock segments on supported sites
    --embed-meta         embed title, artist, and cover-art thumbnail into output
    --limit-rate RATE    cap download speed (e.g. 5M, 500K)
    --template TPL       custom yt-dlp output filename template
    --best               best available resolution
    --1080p              cap height (also --720p, --2160p, etc.)
    --mp4                QuickTime-compatible video (default)
    --original           keep source codecs
    --audio              audio-only download (default mp3)
    --audio-format FMT   audio format: mp3, m4a, wav, or flac (implies --audio)
    --output DIR         destination (default ~/Downloads)
    --cookies NAME       read browser cookies (safari, chrome, firefox, or none)
    --playlist           download an entire playlist instead of a single video
    --concurrency N      parallel batch downloads (1-16, default 1)
    --save               remember output, format, resolution, cookies, preset, and theme
    --doctor             check dependencies and paths
    --update             update spidercam/snag and yt-dlp

  Pass multiple URLs for sequential downloads, or pipe one URL per line.
  A format or quality flag with a URL skips the picker.
  Powered by yt-dlp — YouTube, X, Instagram, Threads, TikTok & 1800+ sites.
`

const args = parseArgs(process.argv.slice(2))

if (args.error) {
  console.error(`snag: ${args.error}\nTry “snag --help” for usage.`)
  process.exit(1)
}

if (args.help) {
  console.log(HELP)
  process.exit(0)
}

if (args.version) {
  console.log('spidercam/snag', VERSION)
  process.exit(0)
}

function suppressFfiExperimentalWarning() {
  const original = process.emitWarning
  process.emitWarning = function emitWarning(this: NodeJS.Process, warning: string | Error, ...rest: unknown[]) {
    const message = typeof warning === 'string' ? warning : warning.message
    if (message.includes('FFI is an experimental feature')) return
    return (original as (...a: unknown[]) => void).call(this, warning, ...rest)
  } as typeof process.emitWarning
}

async function run() {
  if (args.command === 'doctor') {
    console.log('spidercam/snag', VERSION)
    return doctor()
  }
  if (args.command === 'update') {
    const script = fileURLToPath(new URL('../install.sh', import.meta.url))
    if (path.basename(path.dirname(path.dirname(script))) !== 'node_modules')
      throw new Error('Use install.sh to install from a source checkout.')
    const parent = path.resolve(path.dirname(script), '../..')
    const prefix = path.basename(parent) === 'lib' ? path.dirname(parent) : parent
    execFileSync('sh', [script], {stdio: 'inherit', env: {...process.env, SNAG_PREFIX: prefix}})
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
    gif: args.gif,
    subs: args.subs,
    sponsorBlock: args.sponsorBlock ?? options.sponsorBlock,
    embedMeta: args.embedMeta ?? options.embedMeta,
    limitRate: args.limitRate ?? options.limitRate,
    template: args.template,
    start: args.start,
    end: args.end,
    keepOriginal: args.keepOriginal,
    concurrency: args.concurrency,
  }
  if (urls.length && (args.direct || urls.length > 1 || !process.stdin.isTTY || !process.stdout.isTTY)) {
    return batch(urls, options, batchOpts)
  }

  suppressFfiExperimentalWarning()

  const [{createCliRenderer}, {runApp}] = await Promise.all([import('@opentui/core'), import('./app.js')])

  const renderer = await createCliRenderer({
    screenMode: 'alternate-screen',
    exitOnCtrlC: false,
    useMouse: true,
    consoleMode: 'disabled',
    targetFps: 30,
  })

  const restoreOnCrash = (error: unknown) => {
    try {
      renderer.destroy()
    } catch {
      // best-effort terminal restore
    }
    console.error(error)
    process.exit(1)
  }
  process.once('uncaughtException', restoreOnCrash)
  process.once('unhandledRejection', restoreOnCrash)

  let outcome: Outcome = {}
  try {
    outcome = await runApp(renderer, {
      options,
      optimizeOptions,
      defaultPreset: args.preset ?? options.preset,
      autoOptimize: Boolean(activeOptimize),
      subs: args.subs,
      sponsorBlock: args.sponsorBlock ?? options.sponsorBlock,
      embedMeta: args.embedMeta ?? options.embedMeta,
      limitRate: args.limitRate ?? options.limitRate,
      template: args.template,
      start: args.start,
      end: args.end,
      keepOriginal: args.keepOriginal,
      concurrency: args.concurrency,
      initialUrl: args.initialUrl,
      initialThemeMode: args.themeMode ?? options.theme ?? 'auto',
    })
  } finally {
    process.off('uncaughtException', restoreOnCrash)
    process.off('unhandledRejection', restoreOnCrash)
    renderer.destroy()
  }

  if (outcome.urls) return batch(outcome.urls, options, batchOpts)
  if (outcome.filepath) {
    if (outcome.summary) console.error(outcome.summary)
    console.log(`✓ snagged → ${outcome.filepath}`)
  }
}

await run().catch(error => {
  console.error('snag:', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
