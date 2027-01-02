import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {BoxRenderable, type CliRenderer, type KeyEvent, type PasteEvent, TextRenderable} from '@opentui/core'
import {createFramedInput} from './components/framed-input.js'
import {LogoView} from './components/logo.js'
import {createPanel} from './components/panel.js'
import {createPillRow, type PillSpec} from './components/pill.js'
import {ProgressBarView, SpeedSparkline, SpinnerTicker} from './components/progress-bar.js'
import {SelectListView} from './components/select-list.js'
import {type ShortcutHint, ShortcutsView} from './components/shortcuts.js'
import {chunk, paletteFor, styled, themeBackground} from './components/style.js'
import {TextInputView} from './components/text-input.js'
import {AUDIO_FORMATS, type AudioFormat, FILENAME_STYLES, isValidProxyUrl} from './lib/args.js'
import {openFile, readClipboardAsync, revealFile, writeClipboard} from './lib/clipboard.js'
import {conversionLabel} from './lib/commands.js'
import {formatBytes, formatDuration, formatEta, formatSpeed, shortenPath, truncate, wrapText} from './lib/format.js'
import {addHistoryEntry, addToHistory, type HistoryEntry, loadHistoryEntries} from './lib/history.js'
import {localFile} from './lib/local.js'
import {sendNotification} from './lib/notify.js'
import {
  exportGif,
  extractAudio,
  extractFrame,
  type OptimizeOptions,
  optimize,
  type Preset,
  presets,
} from './lib/optimize.js'
import {DEFAULT_ARCHIVE_FILE, directChoice, type ResolvedPreferences, savePreferences} from './lib/options.js'
import {detectPlatform, isProbablyUrl, type Platform} from './lib/platforms.js'
import {type Conversion, formatTimestamp, parseTimestamp} from './lib/quicktime.js'
import {loadThumbnail} from './lib/thumbnail.js'
import {downloadTranscript, TRANSCRIPT_FORMATS, type TranscriptFormat} from './lib/transcript.js'
import {
  availableSubLanguages,
  buildChoices,
  type DownloadChoice,
  type DownloadProgress,
  download,
  downloadAll,
  downloadThumbnail,
  ensureYtDlp,
  findFfmpeg,
  isAuthOrBotError,
  isPlaylistUrl,
  type PlaylistEntry,
  type PlaylistInfo,
  probe,
  probePlaylist,
  type VideoInfo,
} from './lib/ytdlp.js'
import {nextThemeMode, type Theme, type ThemeMode, themeFor} from './theme.js'

const SNAG_BUTTON = 'snag'
const DONE_LABEL = '↵ snag another'
const TAGLINE = 'snag any video. paste. snag. done.'
const PLATFORMS_LINE = 'youtube · x · instagram · threads · tiktok · +1800 more'

function columnsFor(text: string) {
  const [label, ...details] = text.split(' · ')
  return {label: label!, meta: details.join(' · ')}
}

const GIF_STEPS = [
  {width: 480, fps: 15},
  {width: 720, fps: 20},
  {width: 1080, fps: 24},
  {width: 360, fps: 10},
]
type ExportTarget = Preset | 'gif' | 'audio' | 'frame'
function buildPresetItems(
  audioFmt: AudioFormat,
  local: boolean,
  gifLabel: string,
): Array<{value: ExportTarget; label: string; meta: string}> {
  return [
    ...(Object.keys(presets) as Preset[]).map(value => ({value, ...columnsFor(presets[value].label)})),
    {value: 'gif', label: 'GIF', meta: gifLabel},
    ...(local ? [{value: 'frame' as const, label: 'Grab frame (PNG)', meta: 'at trim start'}] : []),
    {value: 'audio', label: `Audio (${audioFmt.toUpperCase()})`, meta: 'extract audio track'},
  ]
}

const HEIGHT_STEPS = [0, 1080, 720, 480] as const
const PREF_HEIGHT_STEPS = [0, 2160, 1080, 720, 480] as const
const FORMAT_STEPS = ['mp4', 'original', 'audio'] as const
const COOKIE_STEPS = [undefined, 'safari', 'chrome', 'firefox', 'brave', 'edge'] as const
const PRESET_STEPS = ['balanced', 'light', 'maximum'] as const
const RATE_STEPS = [undefined, '2M', '5M', '10M', '25M'] as const
const FILENAME_STYLE_LABELS: Record<(typeof FILENAME_STYLES)[number], string> = {
  title: 'title',
  uploader: 'uploader - title',
  date: 'date - title',
}

type SizeStep = {bytes?: number; label: string}
const SIZE_STEPS: readonly SizeStep[] = [
  {bytes: undefined, label: 'No cap'},
  {bytes: 10 * 1024 ** 2, label: '≤ 10 MB · Discord'},
  {bytes: 25 * 1024 ** 2, label: '≤ 25 MB · Slack'},
  {bytes: 50 * 1024 ** 2, label: '≤ 50 MB'},
  {bytes: 100 * 1024 ** 2, label: '≤ 100 MB'},
]

function sizeCapLabel(bytes?: number): string {
  if (!bytes) return 'No cap'
  const match = SIZE_STEPS.find(step => step.bytes === bytes)
  return match ? match.label : `≤ ${formatBytes(bytes)}`
}

const choiceLabel = (choice: DownloadChoice) => `${choice.kind === 'audio' ? '♪ ' : '▶ '}${choice.label}`

function nextInCycle<T>(values: readonly T[], current: T): T {
  const index = values.indexOf(current)
  return values[(index + 1) % values.length]!
}

function formatTrimRange(start?: number, end?: number): string {
  if (start === undefined && end === undefined) return 'Full'
  const s = start !== undefined ? formatDuration(start) : '0:00'
  const e = end !== undefined ? formatDuration(end) : 'end'
  return `${s}–${e}`
}

function formatShortDate(iso?: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-US', {month: 'short', day: 'numeric'})
}

function partLabel(progress: DownloadProgress): string {
  return progress.totalParts > 1 ? `part ${progress.part + 1}/${progress.totalParts}  ` : ''
}

function downloadMeta(progress: DownloadProgress, spark = ''): string {
  const speed = progress.speed ? formatSpeed(progress.speed) : ''
  const eta = progress.eta ? `${formatEta(progress.eta)} left` : ''
  const sparkPart = spark ? `${spark}  ` : ''
  return `${partLabel(progress)}${sparkPart}${speed.padStart(10)}  ${eta.padEnd(12)}`
}

function indeterminateMeta(progress: DownloadProgress, spark = ''): string {
  const bytes = formatBytes(progress.downloadedBytes)
  const speed = progress.speed ? formatSpeed(progress.speed) : ''
  const sparkPart = spark ? `${spark}  ` : ''
  return `${partLabel(progress)}${sparkPart}${bytes.padStart(8)}  ${speed.padEnd(10)}`
}

function hasSingleVideoId(url: string): boolean {
  try {
    const parsed = new URL(url)
    return Boolean(parsed.searchParams.get('v'))
  } catch {
    return false
  }
}

export type Outcome = {filepath?: string; summary?: string; urls?: string[]}

type JobFlags = {
  autoOptimize?: boolean
  subs?: boolean | string
  sponsorBlock?: boolean | string
  embedMeta?: boolean
  start?: number
  end?: number
  keepOriginal?: boolean
}

type QueueItem = {
  url: string
  title?: string
  status: 'queued' | 'active' | 'done' | 'error'
  percent: number | null
  meta: string
  filepath?: string
  error?: string
}

type SettingKey =
  | 'output'
  | 'archive'
  | 'notify'
  | 'proxy'
  | 'cookies'
  | 'format'
  | 'audioFormat'
  | 'height'
  | 'preset'
  | 'sponsorBlock'
  | 'embedMeta'
  | 'limitRate'
  | 'filenameStyle'
  | 'theme'

type Phase =
  | {name: 'input'; warning?: string}
  | {name: 'probing'; status: string}
  | {name: 'picking'}
  | {
      name: 'trim'
      returnTo: 'picking' | 'preset'
      field: 'start' | 'end'
      startText: string
      endText: string
      error?: string
    }
  | {name: 'chapters'}
  | {name: 'playlist'; playlist: PlaylistInfo; selected: Set<number>; cursor: number}
  | {name: 'queue'; items: QueueItem[]; cursor: number; finished: boolean; cancelled?: boolean; notice?: string}
  | {name: 'settings'; editing?: 'output' | 'proxy'; draft?: string; notice?: string}
  | {name: 'history'; query: string; notice?: string}
  | {name: 'preset'}
  | {
      name: 'downloading'
      choice: DownloadChoice
      conversion?: Conversion
      progress?: DownloadProgress
      processing: boolean
      refreshing?: boolean
    }
  | {name: 'done'; stats: string; filepath: string; summary?: string; notice?: string}
  | {name: 'error'; message: string; retry?: () => void}

const HINTS: Record<Phase['name'], Array<[string, string]>> = {
  input: [
    ['↵', 'snag'],
    ['^p', 'prefs'],
    ['^c', 'quit'],
  ],
  probing: [
    ['esc', 'cancel'],
    ['^c', 'quit'],
  ],
  preset: [
    ['↑↓', 'choose'],
    ['↵', 'optimize'],
    ['h', 'hevc'],
    ['r', 'res'],
    ['s', 'size'],
    ['esc', 'back'],
    ['^c', 'quit'],
  ],
  picking: [
    ['↑↓', 'choose'],
    ['↵', 'snag'],
    ['t', 'trim'],
    ['s', 'subs'],
    ['a', 'audio'],
    ['b', 'sponsor'],
    ['esc', 'back'],
    ['^c', 'quit'],
  ],
  trim: [
    ['⇥', 'switch'],
    ['↵', 'apply'],
    ['c', 'clear'],
    ['esc', 'back'],
  ],
  chapters: [
    ['↑↓', 'choose'],
    ['↵', 'trim to chapter'],
    ['esc', 'back'],
  ],
  playlist: [
    ['space', 'toggle'],
    ['a', 'all'],
    ['↵', 'download'],
    ['esc', 'back'],
  ],
  queue: [
    ['esc', 'cancel'],
    ['^c', 'quit'],
  ],
  settings: [
    ['↑↓', 'choose'],
    ['↵', 'change'],
    ['esc', 'done'],
  ],
  history: [
    ['↑↓', 'choose'],
    ['↵', 'snag'],
    ['o', 'open'],
    ['f', 'reveal'],
    ['z', 'optimize'],
    ['esc', 'back'],
  ],
  downloading: [
    ['esc', 'cancel'],
    ['^c', 'quit'],
  ],
  done: [
    ['o', 'open'],
    ['f', 'reveal'],
    ['c', 'copy'],
    ['z', 'optimize'],
    ['^c', 'quit'],
  ],
  error: [
    ['↵', 'try again'],
    ['^c', 'quit'],
  ],
}

export type AppProps = {
  options: ResolvedPreferences
  optimizeOptions: OptimizeOptions
  defaultPreset?: Preset
  autoOptimize?: boolean
  subs?: boolean | string
  sponsorBlock?: boolean | string
  embedMeta?: boolean
  limitRate?: string
  template?: string
  start?: number
  end?: number
  keepOriginal?: boolean
  splitChapters?: boolean
  gifWidth?: number
  gifFps?: number
  concurrency?: number
  initialUrl?: string
  clipboardUrl?: string
  initialThemeMode?: ThemeMode
  animatedLogo?: boolean
  historyFile?: string
  preferencesFile?: string
}

export type AppServices = {
  ensureYtDlp: typeof ensureYtDlp
  probe: typeof probe
  probePlaylist: typeof probePlaylist
  downloadAll: typeof downloadAll
  extractFrame: typeof extractFrame
  downloadTranscript: typeof downloadTranscript
  downloadThumbnail: typeof downloadThumbnail
  sendNotification: typeof sendNotification
  findFfmpeg: typeof findFfmpeg
  download: typeof download
  optimize: typeof optimize
  exportGif: typeof exportGif
  extractAudio: typeof extractAudio
  addToHistory: typeof addToHistory
  loadHistoryEntries: typeof loadHistoryEntries
  addHistoryEntry: typeof addHistoryEntry
  savePreferences: typeof savePreferences
}

function makeGap(ctx: CliRenderer, id: string, lines = 1) {
  return new BoxRenderable(ctx, {id, height: lines, flexShrink: 0})
}

export function runApp(
  renderer: CliRenderer,
  props: AppProps,
  serviceOverrides?: Partial<AppServices>,
): Promise<Outcome> {
  const services: AppServices = {
    ensureYtDlp,
    probe,
    probePlaylist,
    downloadAll,
    extractFrame,
    downloadTranscript,
    downloadThumbnail,
    sendNotification,
    findFfmpeg,
    download,
    optimize,
    exportGif,
    extractAudio,
    addToHistory,
    loadHistoryEntries,
    addHistoryEntry,
    savePreferences,
    ...serviceOverrides,
  }

  return new Promise<Outcome>(resolve => {
    let settled = false
    let outcome: Outcome = {}

    let activeOptions: ResolvedPreferences = {...props.options}
    let themeMode: ThemeMode = props.initialThemeMode ?? activeOptions.theme ?? 'auto'
    let theme: Theme = themeFor(themeMode)
    let url = props.initialUrl ?? ''
    let urlInput = ''
    let clipboardUrl = props.clipboardUrl
    let historyEntries: HistoryEntry[] = services.loadHistoryEntries(props.historyFile)
    let history: string[] = historyEntries.map(entry => entry.url)
    let platform: Platform | undefined
    let info: VideoInfo | undefined
    let thumbnail: Promise<Awaited<ReturnType<typeof loadThumbnail>>> | undefined
    let choices: DownloadChoice[] = []
    let audioFormat: AudioFormat = activeOptions.audioFormat ?? 'mp3'
    let jobFlags: JobFlags = {
      autoOptimize: props.autoOptimize,
      subs: props.subs,
      sponsorBlock: props.sponsorBlock ?? activeOptions.sponsorBlock,
      embedMeta: props.embedMeta ?? activeOptions.embedMeta,
      start: props.start,
      end: props.end,
      keepOriginal: props.keepOriginal,
    }
    let optHevc = Boolean(props.optimizeOptions.hevc)
    let optHeight = props.optimizeOptions.height
    let optMaxSize: number | undefined = props.optimizeOptions.maxSize

    let optFps = props.optimizeOptions.fps
    let muted = Boolean(props.optimizeOptions.mute)
    const initialGif = {width: props.gifWidth ?? 480, fps: props.gifFps ?? 15}
    let gif = initialGif
    const gifLabel = () => `${gif.width}px · ${gif.fps}fps`
    let transcript: TranscriptFormat = 'txt'
    let retryCookie: string | undefined
    let split = Boolean(props.splitChapters)
    const notify = (body: string) => {
      if (activeOptions.notify) services.sendNotification({title: 'snag', body})
    }
    const downloadFiles: typeof downloadAll = async (opts, handlers, signal) =>
      opts.archive || opts.splitChapters
        ? services.downloadAll(opts, handlers, signal)
        : [await services.download(opts, handlers, signal)]
    let ytdlpPath = ''
    let infoJson: string | undefined
    let abortController: AbortController | undefined
    let phase: Phase = props.initialUrl ? {name: 'probing', status: 'warming up…'} : {name: 'input'}

    // Active sub-views for keyboard delegation & in-place updates
    let activeInput: TextInputView | undefined
    let activeSelect:
      | SelectListView<number>
      | SelectListView<ExportTarget>
      | SelectListView<SettingKey>
      | SelectListView<HistoryEntry>
      | undefined
    let activeProgressBar: ProgressBarView | undefined
    let activeDownloadMode: 'conv' | 'proc' | 'det' | 'indet' | 'start' | undefined
    let activeDownloadMeta: TextRenderable | undefined
    let activeDownloadSpinnerRow: TextRenderable | undefined
    let activeInputHintNode: TextRenderable | undefined
    let unsubSpinner: (() => void) | undefined

    const spinner = new SpinnerTicker()
    const sparkline = new SpeedSparkline(10)

    // Warm up ffmpeg discovery in the background so downloads/optimizes never stall on it.
    let ffmpegWarmup: Promise<string | undefined> | undefined
    const getFfmpeg = () => {
      ffmpegWarmup ??= services.findFfmpeg()
      return ffmpegWarmup
    }

    const getDims = () => {
      const columns = renderer.width > 0 ? renderer.width : 80
      const boxWidth = Math.max(14, Math.min(64, columns - 10))
      const contentWidth = Math.max(10, Math.min(columns - 4, 78))
      return {columns, boxWidth, contentWidth}
    }

    const presetDefaultIndex = () =>
      Math.max(
        0,
        buildPresetItems(audioFormat, !isProbablyUrl(url), gifLabel()).findIndex(
          item => item.value === (props.defaultPreset ?? activeOptions.preset ?? 'balanced'),
        ),
      )

    const cleanupSpinner = () => {
      unsubSpinner?.()
      unsubSpinner = undefined
    }

    const finish = () => {
      if (settled) return
      settled = true
      cleanupSpinner()
      spinner.stop()
      logoView.destroy()
      abortController?.abort()
      renderer.keyInput.off('keypress', onKeyPress)
      renderer.keyInput.off('paste', onPaste)
      renderer.off('resize', onResize)
      renderer.off('destroy', finish)
      resolve(outcome)
    }

    // Root centered container
    const rootBox = new BoxRenderable(renderer, {
      id: 'snag-root',
      width: '100%',
      height: '100%',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: themeBackground(theme),
    })

    const centerBox = new BoxRenderable(renderer, {
      id: 'snag-center',
      flexDirection: 'column',
      alignItems: 'center',
      flexShrink: 0,
    })

    const logoView = new LogoView(renderer, {
      theme,
      animated: props.animatedLogo,
      onClick: () => {
        if (phase.name === 'probing' || phase.name === 'downloading' || phase.name === 'queue') cancelRun()
        else if (phase.name === 'done') startAnother()
        else if (phase.name !== 'input') resetToInput()
      },
    })

    const taglineNode = new TextRenderable(renderer, {id: 'snag-tagline', height: 1})
    const platformsNode = new TextRenderable(renderer, {id: 'snag-platforms', height: 1})
    const phaseBox = new BoxRenderable(renderer, {
      id: 'snag-phase',
      flexDirection: 'column',
      alignItems: 'center',
      flexShrink: 0,
    })
    const shortcutsView = new ShortcutsView(renderer, theme)

    centerBox.add(logoView.box)
    const logoGap = makeGap(renderer, 'gap-logo', 1)
    centerBox.add(logoGap)
    centerBox.add(taglineNode)
    centerBox.add(platformsNode)
    const headerGap = makeGap(renderer, 'gap-header', 1)
    centerBox.add(headerGap)
    centerBox.add(phaseBox)
    const footerGap = makeGap(renderer, 'gap-footer', 2)
    centerBox.add(footerGap)
    centerBox.add(shortcutsView.box)
    rootBox.add(centerBox)
    renderer.root.add(rootBox)

    const paintHeader = () => {
      renderer.setBackgroundColor(themeBackground(theme))
      rootBox.backgroundColor = themeBackground(theme)
      taglineNode.content = styled(chunk(TAGLINE, {fg: paletteFor(theme).primary}))
      platformsNode.content = styled(chunk(PLATFORMS_LINE, {fg: paletteFor(theme).gray, dim: theme.dimSecondary}))
    }

    const clearPhaseBox = () => {
      cleanupSpinner()
      activeInput = undefined
      activeSelect = undefined
      activeProgressBar = undefined
      activeDownloadMode = undefined
      activeDownloadMeta = undefined
      activeDownloadSpinnerRow = undefined
      activeInputHintNode = undefined
      for (const child of [...phaseBox.getChildren()]) {
        phaseBox.remove(child)
        child.destroyRecursively()
      }
    }

    const buildInputHintText = () => {
      const warning = phase.name === 'input' ? phase.warning : undefined
      const offered = Boolean(clipboardUrl) && urlInput === ''
      const accepted = Boolean(clipboardUrl) && urlInput === clipboardUrl
      if (warning) return `✗ ${warning}`
      if (offered) return 'link in your clipboard — ⇥ to paste it'
      if (accepted) return 'from your clipboard — ↵ to snag it'
      return ''
    }

    const updateInputHint = () => {
      if (!activeInputHintNode) return
      const text = buildInputHintText()
      const warning = phase.name === 'input' && phase.warning
      activeInputHintNode.content = text
        ? styled(
            chunk(text, {
              fg: warning ? paletteFor(theme).warning : paletteFor(theme).gray,
              dim: !warning && theme.dimSecondary,
            }),
          )
        : ''
    }

    const applyThemeMode = (nextMode: ThemeMode) => {
      themeMode = nextMode
      theme = themeFor(themeMode)
      logoView.setTheme(theme)
      paintHeader()
      renderPhase()
    }

    const cycleTheme = () => {
      applyThemeMode(nextThemeMode(themeMode))
    }

    const recordHistory = (targetUrl: string, filepath?: string) => {
      if (serviceOverrides?.addToHistory && !serviceOverrides.addHistoryEntry) {
        history = services.addToHistory(targetUrl)
        historyEntries = history.map(u => ({url: u}))
        return
      }
      historyEntries = services.addHistoryEntry(
        {
          url: targetUrl,
          title: info?.title,
          platform: platform?.label ?? detectPlatform(targetUrl).label,
          filepath,
        },
        props.historyFile,
      )
      history = historyEntries.map(entry => entry.url)
    }

    const rebuildChoicesFromInfo = () => {
      if (!info) return
      const items = buildChoices(info, audioFormat)
      const original = directChoice({...activeOptions, format: 'original'})
      if (activeOptions.format === 'original') items.unshift(original)
      else {
        items.push(original)
        if (activeOptions.format === 'audio') {
          const audioIndex = items.findIndex(c => c.kind === 'audio')
          if (audioIndex > 0) items.unshift(items.splice(audioIndex, 1)[0]!)
        } else if (activeOptions.height) {
          items.unshift(directChoice(activeOptions))
        }
      }
      choices = items
    }

    const resetToInput = () => {
      url = ''
      urlInput = ''
      platform = undefined
      infoJson = undefined
      info = undefined
      thumbnail = undefined
      choices = []
      retryCookie = undefined
      split = Boolean(props.splitChapters)
      sparkline.reset()
      setPhase({name: 'input'})
    }

    const startAnother = () => {
      jobFlags = {sponsorBlock: activeOptions.sponsorBlock, embedMeta: activeOptions.embedMeta}
      optHevc = Boolean(props.optimizeOptions.hevc)
      optHeight = props.optimizeOptions.height
      optMaxSize = props.optimizeOptions.maxSize
      optFps = props.optimizeOptions.fps
      muted = Boolean(props.optimizeOptions.mute)
      gif = initialGif
      resetToInput()
    }

    const cancelRun = () => {
      abortController?.abort()
      const keep = url
      resetToInput()
      urlInput = keep
      activeInput?.setValue(keep)
      updateInputHint()
    }

    const showPresets = () => {
      void getFfmpeg()
      setPhase({name: 'preset'})
    }

    const back = () => {
      if (phase.name === 'trim') {
        setPhase({name: phase.returnTo})
      } else if (phase.name === 'chapters') {
        setPhase({name: 'picking'})
      } else if (phase.name === 'settings') {
        if (phase.editing) {
          setPhase({name: 'settings'})
        } else {
          setPhase({name: 'input'})
        }
      } else if (phase.name === 'history' || phase.name === 'playlist') {
        resetToInput()
      } else if (phase.name === 'queue') {
        if (phase.finished) startAnother()
        else {
          abortController?.abort()
          phase = {...phase, finished: true, cancelled: true, notice: 'cancelled remaining downloads'}
          renderPhase()
        }
      } else if (phase.name === 'preset' && info && !jobFlags.autoOptimize && isProbablyUrl(url)) {
        setPhase({name: 'picking'})
      } else if (phase.name === 'probing' || phase.name === 'downloading' || phase.name === 'preset') {
        cancelRun()
      } else {
        resetToInput()
      }
    }

    const toggleHevc = () => {
      optHevc = !optHevc
      renderPhase()
    }
    const cycleHeight = () => {
      optHeight = nextInCycle(HEIGHT_STEPS, optHeight)
      renderPhase()
    }
    const cycleMaxSize = () => {
      const idx = SIZE_STEPS.findIndex(step => step.bytes === optMaxSize)
      optMaxSize = SIZE_STEPS[(idx + 1) % SIZE_STEPS.length]!.bytes
      renderPhase()
    }

    const cycleSubs = () => {
      const langs = availableSubLanguages(info)
      const steps: Array<boolean | string | undefined> =
        langs.length > 0 ? [undefined, ...langs.slice(0, 3)] : [undefined, true]
      const idx = steps.indexOf(jobFlags.subs)
      jobFlags.subs = steps[(idx + 1) % steps.length]
      renderPhase()
    }

    const toggleSponsorBlock = () => {
      jobFlags.sponsorBlock = !jobFlags.sponsorBlock
      renderPhase()
    }

    const toggleEmbedMeta = () => {
      jobFlags.embedMeta = !jobFlags.embedMeta
      renderPhase()
    }

    const cycleAudioFormat = () => {
      audioFormat = nextInCycle(AUDIO_FORMATS, audioFormat)
      rebuildChoicesFromInfo()
      renderPhase()
    }

    const openTrim = (returnTo: 'picking' | 'preset' = 'picking') => {
      setPhase({
        name: 'trim',
        returnTo,
        field: 'start',
        startText: jobFlags.start !== undefined ? formatDuration(jobFlags.start) : '',
        endText: jobFlags.end !== undefined ? formatDuration(jobFlags.end) : '',
      })
    }

    const openChapters = () => {
      if (info?.chapters?.length) setPhase({name: 'chapters'})
    }

    const openSettings = () => {
      setPhase({name: 'settings'})
    }

    const openHistory = () => {
      historyEntries = services.loadHistoryEntries(props.historyFile)
      history = historyEntries.map(entry => entry.url)
      if (historyEntries.length === 0) return
      setPhase({name: 'history', query: ''})
    }

    const persistSettings = (notice = 'saved preferences') => {
      try {
        services.savePreferences(activeOptions, props.preferencesFile)
        if (phase.name === 'settings') setPhase({name: 'settings', notice})
      } catch (err) {
        if (phase.name === 'settings')
          setPhase({name: 'settings', notice: err instanceof Error ? err.message : 'could not save'})
      }
    }

    const handleSettingAction = (key: SettingKey) => {
      if (key === 'output' || key === 'proxy') {
        setPhase({name: 'settings', editing: key, draft: activeOptions[key] ?? ''})
        return
      }
      if (key === 'archive') {
        if (activeOptions.archive) delete activeOptions.archive
        else activeOptions.archive = DEFAULT_ARCHIVE_FILE
      } else if (key === 'notify') {
        activeOptions.notify = !activeOptions.notify
      } else if (key === 'cookies') {
        const next = nextInCycle(COOKIE_STEPS, activeOptions.cookies)
        activeOptions = {...activeOptions, cookies: next}
        if (next === undefined) delete activeOptions.cookies
      } else if (key === 'format') {
        activeOptions = {...activeOptions, format: nextInCycle(FORMAT_STEPS, activeOptions.format)}
      } else if (key === 'audioFormat') {
        const next = nextInCycle(AUDIO_FORMATS, activeOptions.audioFormat ?? 'mp3')
        activeOptions = {...activeOptions, audioFormat: next}
        audioFormat = next
      } else if (key === 'height') {
        activeOptions = {...activeOptions, height: nextInCycle(PREF_HEIGHT_STEPS, activeOptions.height)}
      } else if (key === 'preset') {
        activeOptions = {...activeOptions, preset: nextInCycle(PRESET_STEPS, activeOptions.preset ?? 'balanced')}
      } else if (key === 'sponsorBlock') {
        const next = !activeOptions.sponsorBlock
        activeOptions = {...activeOptions, sponsorBlock: next}
        jobFlags.sponsorBlock = next
      } else if (key === 'embedMeta') {
        const next = !activeOptions.embedMeta
        activeOptions = {...activeOptions, embedMeta: next}
        jobFlags.embedMeta = next
      } else if (key === 'limitRate') {
        const next = nextInCycle(RATE_STEPS, activeOptions.limitRate)
        activeOptions = {...activeOptions, limitRate: next}
        if (next === undefined) delete activeOptions.limitRate
      } else if (key === 'filenameStyle') {
        const next = nextInCycle(FILENAME_STYLES, activeOptions.filenameStyle ?? 'title')
        activeOptions = {...activeOptions, filenameStyle: next}
      } else if (key === 'theme') {
        const next = nextThemeMode(themeMode)
        activeOptions = {...activeOptions, theme: next}
        themeMode = next
        theme = themeFor(themeMode)
        logoView.setTheme(theme)
        paintHeader()
      }
      persistSettings()
    }

    const handleDoneAction = (action: 'open' | 'reveal' | 'copy' | 'optimize') => {
      if (phase.name !== 'done' || !phase.filepath) return
      if (action === 'open') {
        const ok = openFile(phase.filepath)
        setPhase({...phase, notice: ok ? 'opened file' : 'could not open file'})
      } else if (action === 'reveal') {
        const ok = revealFile(phase.filepath)
        setPhase({...phase, notice: ok ? 'revealed in folder' : 'could not open folder'})
      } else if (action === 'copy') {
        const ok = writeClipboard(phase.filepath)
        setPhase({...phase, notice: ok ? 'copied path to clipboard' : 'could not copy path'})
      } else if (action === 'optimize') {
        jobFlags = {sponsorBlock: activeOptions.sponsorBlock}
        url = phase.filepath
        info = undefined
        infoJson = undefined
        showPresets()
      }
    }

    const runQueueItems = (items: QueueItem[], indicesToRun: number[]) => {
      const controller = new AbortController()
      abortController = controller
      const cursor = phase.name === 'queue' ? phase.cursor : 0
      setPhase({name: 'queue', items, cursor, finished: false})

      const concurrency = Math.max(1, Math.min(props.concurrency ?? 2, indicesToRun.length || 1))
      const choice = directChoice(activeOptions)

      let lastQueuePaint = 0
      let queuePaintTimer: ReturnType<typeof setTimeout> | undefined
      const repaintQueue = () => {
        const now = Date.now()
        const wait = 50 - (now - lastQueuePaint)
        if (wait <= 0) {
          if (queuePaintTimer) {
            clearTimeout(queuePaintTimer)
            queuePaintTimer = undefined
          }
          lastQueuePaint = now
          if (phase.name === 'queue') renderPhase()
        } else if (!queuePaintTimer) {
          queuePaintTimer = setTimeout(() => {
            queuePaintTimer = undefined
            lastQueuePaint = Date.now()
            if (phase.name === 'queue') renderPhase()
          }, wait)
        }
      }

      void (async () => {
        try {
          const ytdlp = ytdlpPath || (await services.ensureYtDlp(() => {}, controller.signal))
          ytdlpPath = ytdlp
          const ffmpegLocation = await getFfmpeg()
          let pointer = 0

          const worker = async () => {
            while (pointer < indicesToRun.length && !controller.signal.aborted) {
              const idx = indicesToRun[pointer++]!
              const item = items[idx]!
              item.status = 'active'
              item.percent = null
              item.error = undefined
              item.meta = 'starting…'
              repaintQueue()
              try {
                const files = await downloadFiles(
                  {
                    ytdlp,
                    ffmpegLocation,
                    url: item.url,
                    splitChapters: props.splitChapters,
                    choice,
                    outDir: activeOptions.output,
                    cookies: retryCookie ?? activeOptions.cookies,
                    proxy: activeOptions.proxy,
                    archive: activeOptions.archive,
                    subs: jobFlags.subs,
                    sponsorBlock: jobFlags.sponsorBlock,
                    embedMeta: jobFlags.embedMeta,
                    limitRate: props.limitRate ?? activeOptions.limitRate,
                    filenameStyle: activeOptions.filenameStyle,
                    template: props.template,
                    start: jobFlags.start,
                    end: jobFlags.end,
                  },
                  {
                    onProgress: p => {
                      if (p.totalBytes) {
                        item.percent = p.downloadedBytes / p.totalBytes
                        item.meta = p.speed ? formatSpeed(p.speed) : `${Math.round(item.percent * 100)}%`
                      } else {
                        item.percent = null
                        item.meta = formatBytes(p.downloadedBytes)
                      }
                      repaintQueue()
                    },
                    onProcessing: c => {
                      item.percent = c ? c.fraction : 1
                      item.meta = c ? conversionLabel(c) : 'processing…'
                      repaintQueue()
                    },
                  },
                  controller.signal,
                )
                item.status = 'done'
                item.percent = 1
                const filepath = files[0]
                item.filepath = filepath
                item.meta = filepath
                  ? files.length > 1
                    ? `Saved ${files.length} chapters`
                    : path.basename(filepath)
                  : 'archive · skipped'
                if (filepath) {
                  outcome = {filepath}
                  recordHistory(item.url, filepath)
                }
              } catch (err) {
                if (controller.signal.aborted) return
                item.status = 'error'
                item.error = err instanceof Error ? err.message : String(err)
                item.meta = truncate(item.error, 30)
              }
              repaintQueue()
            }
          }

          await Promise.all(Array.from({length: concurrency}, () => worker()))
          if (queuePaintTimer) {
            clearTimeout(queuePaintTimer)
            queuePaintTimer = undefined
          }
          if (phase.name === 'queue') {
            phase = {...phase, finished: true}
            if (!controller.signal.aborted)
              notify(`Queue finished · ${items.filter(i => i.status === 'error').length} failed`)
            renderPhase()
          }
        } catch (err) {
          if (controller.signal.aborted) return
          setPhase({name: 'error', message: err instanceof Error ? err.message : String(err)})
        }
      })()
    }

    const startQueue = (entries: Array<{url: string; title?: string}>) => {
      const items: QueueItem[] = entries.map(entry => ({
        url: entry.url,
        title: entry.title,
        status: 'queued',
        percent: 0,
        meta: 'queued',
      }))
      runQueueItems(
        items,
        items.map((_, i) => i),
      )
    }

    const retryFailedQueue = () => {
      if (phase.name !== 'queue' || !phase.finished) return
      const failedIndices: number[] = []
      phase.items.forEach((item, idx) => {
        if (item.status === 'error') {
          item.status = 'queued'
          item.percent = 0
          item.meta = 'queued'
          failedIndices.push(idx)
        }
      })
      if (failedIndices.length > 0) runQueueItems(phase.items, failedIndices)
    }

    const handleUrlSubmit = (value: string) => {
      const trimmed = value.trim()
      const urls = trimmed.split(/\s+/).filter(Boolean)
      if (urls.length === 0 || !urls.every(isProbablyUrl)) {
        const file = localFile(trimmed)
        if (file) {
          url = file
          showPresets()
        } else {
          setPhase({name: 'input', warning: 'paste a full URL or drop an existing video file'})
        }
        return
      }
      if (urls.length > 1) {
        startQueue(urls.map(u => ({url: u})))
        return
      }
      url = trimmed
      void startProbe(trimmed)
    }

    const startProbe = async (targetUrl: string, skipPlaylistCheck = false) => {
      if (!isProbablyUrl(targetUrl)) {
        showPresets()
        return
      }
      const controller = new AbortController()
      abortController = controller
      platform = detectPlatform(targetUrl)
      void getFfmpeg()
      setPhase({name: 'probing', status: 'warming up…'})
      try {
        const ytdlp =
          ytdlpPath ||
          (await services.ensureYtDlp(status => {
            if (!controller.signal.aborted && phase.name === 'probing') {
              phase = {name: 'probing', status}
              updateShortcuts()
            }
          }, controller.signal))
        ytdlpPath = ytdlp
        if (controller.signal.aborted) return

        if (!skipPlaylistCheck && isPlaylistUrl(targetUrl)) {
          phase = {name: 'probing', status: 'fetching playlist…'}
          updateShortcuts()
          const playlist = await services
            .probePlaylist(ytdlp, targetUrl, controller.signal, {
              cookies: retryCookie ?? activeOptions.cookies,
              proxy: activeOptions.proxy,
            })
            .catch(() => undefined)
          if (controller.signal.aborted) return
          if (playlist && playlist.entries.length > 1) {
            const selected = new Set(playlist.entries.map((_, i) => i))
            setPhase({name: 'playlist', playlist, selected, cursor: 0})
            return
          }
        }

        phase = {name: 'probing', status: 'fetching video info…'}
        updateShortcuts()
        const probed = await services.probe(ytdlp, targetUrl, controller.signal, {
          cookies: retryCookie ?? activeOptions.cookies,
          proxy: activeOptions.proxy,
        })
        if (controller.signal.aborted) return
        infoJson = probed.infoJson
        info = probed.info
        rebuildChoicesFromInfo()
        if (jobFlags.autoOptimize) showPresets()
        else setPhase({name: 'picking'})
      } catch (error) {
        if (controller.signal.aborted) return
        setPhase({name: 'error', message: error instanceof Error ? error.message : String(error)})
      }
    }

    const handlePick = (index: number) => {
      if (index === choices.length || index === choices.length + 1) {
        startJob(directChoice(activeOptions), undefined, index === choices.length ? 'transcript' : 'thumbnail')
        return
      }
      if (index === choices.length + 2) {
        startJob(directChoice({...activeOptions, height: 0, format: 'original'}), undefined, 'gif')
        return
      }
      if (index === choices.length + 3) {
        showPresets()
        return
      }
      const choice = choices[index]
      if (choice) startJob(choice)
    }

    const handlePreset = (target: ExportTarget) => {
      if (target === 'gif' || target === 'frame') {
        startJob(directChoice({...activeOptions, height: 0, format: 'original'}), undefined, target)
      } else if (target === 'audio') {
        startJob(directChoice({...activeOptions, height: 0, format: 'audio', audioFormat}), undefined, 'audio')
      } else {
        startJob(directChoice({...activeOptions, height: 0, format: 'original'}), target)
      }
    }

    // Coalesce high-frequency yt-dlp / ffmpeg progress updates to ~30fps
    let lastProgressPaint = 0
    let pendingProgressTimer: ReturnType<typeof setTimeout> | undefined

    const scheduleDownloadPaint = () => {
      const now = Date.now()
      const wait = 33 - (now - lastProgressPaint)
      if (wait <= 0) {
        if (pendingProgressTimer) {
          clearTimeout(pendingProgressTimer)
          pendingProgressTimer = undefined
        }
        lastProgressPaint = now
        paintDownloadingInPlace()
      } else if (!pendingProgressTimer) {
        pendingProgressTimer = setTimeout(() => {
          pendingProgressTimer = undefined
          lastProgressPaint = Date.now()
          paintDownloadingInPlace()
        }, wait)
      }
    }

    const startJob = (
      choice: DownloadChoice,
      compression?: Preset,
      exportMode?: 'gif' | 'audio' | 'frame' | 'transcript' | 'thumbnail',
    ) => {
      const controller = new AbortController()
      abortController = controller
      sparkline.reset()
      const started = performance.now()
      const remote = isProbablyUrl(url)
      const label =
        exportMode === 'frame'
          ? 'Grab frame (PNG)'
          : exportMode === 'transcript'
            ? 'Export transcript'
            : exportMode === 'thumbnail'
              ? 'Download thumbnail'
              : exportMode === 'gif'
                ? 'GIF · animated loop'
                : exportMode === 'audio'
                  ? `Audio · ${audioFormat.toUpperCase()}`
                  : compression
                    ? presets[compression].label
                    : choice.label
      setPhase({
        name: 'downloading',
        processing: !remote,
        choice: {...choice, label},
      })
      void (async () => {
        const handlers = {
          onProgress: (progress: DownloadProgress) => {
            if (phase.name !== 'downloading') return
            sparkline.push(progress.speed)
            phase = {...phase, progress, processing: false}
            scheduleDownloadPaint()
          },
          onProcessing: (conversion?: Conversion) => {
            if (phase.name !== 'downloading') return
            phase = {...phase, processing: true, conversion}
            scheduleDownloadPaint()
          },
        }
        try {
          const ffmpegLocation = await getFfmpeg()
          controller.signal.throwIfAborted()
          if (
            (compression || exportMode === 'gif' || exportMode === 'frame' || exportMode === 'audio') &&
            !ffmpegLocation
          )
            throw new Error('Missing FFmpeg')
          let filepath = url
          let summary: string | undefined
          if (remote) {
            const base = {
              ytdlp: ytdlpPath,
              ffmpegLocation,
              url,
              choice,
              splitChapters: !compression && !exportMode && split && Boolean(info?.chapters?.length),
              outDir: activeOptions.output,
              cookies: retryCookie ?? activeOptions.cookies,
              proxy: activeOptions.proxy,
              archive: activeOptions.archive,
              subs: jobFlags.subs,
              sponsorBlock: jobFlags.sponsorBlock,
              embedMeta: jobFlags.embedMeta,
              limitRate: props.limitRate ?? activeOptions.limitRate,
              filenameStyle: activeOptions.filenameStyle,
              template: props.template,
              start: jobFlags.start,
              end: jobFlags.end,
            }
            let files: string[]
            if (exportMode === 'transcript')
              files = await services.downloadTranscript(
                {...base, format: transcript, langs: typeof jobFlags.subs === 'string' ? jobFlags.subs : undefined},
                controller.signal,
              )
            else if (exportMode === 'thumbnail') files = [await services.downloadThumbnail(base, controller.signal)]
            else {
              try {
                files = await downloadFiles({...base, infoJson}, handlers, controller.signal)
              } catch (error) {
                if (controller.signal.aborted || !infoJson) throw error
                if (phase.name === 'downloading') {
                  phase = {...phase, progress: undefined, refreshing: true}
                  paintDownloadingInPlace()
                }
                files = await downloadFiles(base, handlers, controller.signal)
              }
            }
            controller.signal.throwIfAborted()
            if (!files[0]) {
              if (exportMode === 'transcript') throw new Error('No transcript available')
              const stats = 'Already in download archive · skipped'
              outcome = {}
              setPhase({name: 'done', stats, filepath: ''})
              notify(stats)
              return
            }
            filepath = files[0]
            if (base.splitChapters) summary = `Saved ${files.length} chapters`
            else if (files.length > 1) summary = `Saved ${files.length} files`
          }
          const result =
            exportMode === 'frame' && ffmpegLocation
              ? await services.extractFrame(
                  filepath,
                  ffmpegLocation,
                  {output: activeOptions.output, start: jobFlags.start},
                  controller.signal,
                )
              : exportMode === 'gif' && ffmpegLocation
                ? await services.exportGif(
                    filepath,
                    ffmpegLocation,
                    {
                      output: activeOptions.output,
                      ...gif,
                      start: remote ? undefined : jobFlags.start,
                      end: remote ? undefined : jobFlags.end,
                    },
                    controller.signal,
                    handlers.onProcessing,
                  )
                : exportMode === 'audio' && !remote && ffmpegLocation
                  ? await services.extractAudio(
                      filepath,
                      ffmpegLocation,
                      {
                        output: activeOptions.output,
                        format: audioFormat,
                        start: jobFlags.start,
                        end: jobFlags.end,
                      },
                      controller.signal,
                      handlers.onProcessing,
                    )
                  : compression && ffmpegLocation
                    ? await services.optimize(
                        filepath,
                        ffmpegLocation,
                        compression,
                        {
                          ...props.optimizeOptions,
                          output: activeOptions.output,
                          hevc: optHevc,
                          fps: optFps,
                          mute: muted,
                          height: optHeight,
                          maxSize: optMaxSize,
                          start: remote ? undefined : jobFlags.start,
                          end: remote ? undefined : jobFlags.end,
                          subs: Boolean(jobFlags.subs),
                        },
                        controller.signal,
                        handlers.onProcessing,
                      )
                    : {filepath, summary}
          controller.signal.throwIfAborted()
          if (
            remote &&
            (compression || exportMode === 'gif') &&
            jobFlags.keepOriginal === false &&
            result.filepath !== filepath
          ) {
            await fs.rm(filepath, {force: true}).catch(() => {})
          }
          if (remote) recordHistory(url, result.filepath)
          if (pendingProgressTimer) {
            clearTimeout(pendingProgressTimer)
            pendingProgressTimer = undefined
          }
          const stat = await fs.stat(result.filepath).catch(() => undefined)
          controller.signal.throwIfAborted()
          const elapsed = ((performance.now() - started) / 1000).toFixed(1)
          const stats = [stat && (formatBytes(stat.size) || '0 B'), `${elapsed}s elapsed`].filter(Boolean).join(' · ')
          outcome = result
          setPhase({name: 'done', stats, ...result})
          notify(result.summary ?? path.basename(result.filepath))
        } catch (error) {
          if (pendingProgressTimer) {
            clearTimeout(pendingProgressTimer)
            pendingProgressTimer = undefined
          }
          if (controller.signal.aborted) return
          setPhase({
            name: 'error',
            retry: () => startJob(choice, compression, exportMode),
            message: error instanceof Error ? error.message : String(error),
          })
        }
      })()
    }

    const retryBrowser = () => nextInCycle(COOKIE_STEPS, retryCookie ?? activeOptions.cookies) ?? 'safari'
    const canRetry = () => phase.name === 'error' && isProbablyUrl(url) && isAuthOrBotError(phase.message)
    const retryCookies = () => {
      if (phase.name !== 'error') return
      retryCookie = retryBrowser()
      if (phase.retry) {
        infoJson = undefined
        phase.retry()
      } else void startProbe(url)
    }
    const cycleFps = () => {
      optFps = nextInCycle([undefined, 30, 24, 60], optFps)
      renderPhase()
    }
    const toggleMute = () => {
      muted = !muted
      renderPhase()
    }
    const cycleGif = () => {
      const i = GIF_STEPS.findIndex(step => step.width === gif.width && step.fps === gif.fps)
      gif = GIF_STEPS[(i + 1) % GIF_STEPS.length]!
      renderPhase()
    }
    const cycleTranscript = () => {
      transcript = nextInCycle(TRANSCRIPT_FORMATS, transcript)
      renderPhase()
    }
    const toggleSplit = () => {
      split = !split
      renderPhase()
    }
    const hintAction = (key: string): (() => void) | undefined => {
      if (key === 'k' && canRetry()) return retryCookies
      if (key === '^c') return finish
      if (key === '^t') return cycleTheme
      if (key === '^p' && phase.name === 'input') return openSettings
      if (key === '^r' && phase.name === 'input') return openHistory
      if (key === 'esc') return back
      if (key === 'h' && phase.name === 'preset') return toggleHevc
      if (key === 'r' && phase.name === 'preset') return cycleHeight
      if (key === 's' && phase.name === 'preset') return cycleMaxSize
      if (key === 't' && phase.name === 'preset') return () => openTrim('preset')
      if (key === 'a' && phase.name === 'preset') return cycleAudioFormat
      if (key === 't' && phase.name === 'picking') return () => openTrim('picking')
      if (key === 's' && phase.name === 'picking') return cycleSubs
      if (key === 'a' && phase.name === 'picking') return cycleAudioFormat
      if (key === 'b' && phase.name === 'picking') return toggleSponsorBlock
      if (key === 'm' && phase.name === 'picking') return toggleEmbedMeta
      if (key === 'c' && phase.name === 'picking') return openChapters
      if (key === 'r' && phase.name === 'queue' && phase.finished) return retryFailedQueue
      if (key === 'o' && phase.name === 'done') return () => handleDoneAction('open')
      if (key === 'f' && phase.name === 'done') return () => handleDoneAction('reveal')
      if (key === 'c' && phase.name === 'done') return () => handleDoneAction('copy')
      if (key === 'z' && phase.name === 'done') return () => handleDoneAction('optimize')
      if (key === '↵') {
        if (phase.name === 'input') return () => handleUrlSubmit(urlInput)
        if (phase.name === 'preset') {
          return () => {
            const item = (activeSelect as SelectListView<ExportTarget> | undefined)?.getSelectedItem()
            if (item) handlePreset(item.value)
          }
        }
        if (phase.name === 'picking') {
          return () => {
            const item = (activeSelect as SelectListView<number> | undefined)?.getSelectedItem()
            if (item) handlePick(item.value)
          }
        }
        if (phase.name === 'done' || (phase.name === 'queue' && phase.finished)) return startAnother
        if (phase.name === 'error') return resetToInput
      }
      return undefined
    }

    const updateShortcuts = () => {
      let raw: Array<[string, string]> = [...HINTS[phase.name], ['^t', `theme:${theme.mode}`]]
      if (canRetry()) raw.unshift(['k', `retry with ${retryBrowser()} cookies`])
      if (phase.name === 'done' && !phase.filepath) raw = raw.filter(([key]) => key.startsWith('^'))
      if (phase.name === 'input' && historyEntries.length > 0) {
        raw = [raw[0]!, ['^r', 'recent'], ['↑', 'history'], ...raw.slice(1)]
      } else if (phase.name === 'picking' && info?.chapters?.length) {
        raw = [...raw.slice(0, 2), ['c', 'chapters'], ...raw.slice(2)]
      } else if (phase.name === 'playlist' && hasSingleVideoId(url)) {
        raw = [...raw.slice(0, 2), ['v', 'video only'], ...raw.slice(2)]
      } else if (phase.name === 'queue' && phase.finished) {
        const hasErrors = phase.items.some(i => i.status === 'error')
        raw = [
          ['↑↓', 'select'],
          ['o', 'open'],
          ['f', 'reveal'],
          ...(hasErrors ? ([['r', 'retry failed']] as Array<[string, string]>) : []),
          ['↵', 'snag another'],
          ['^c', 'quit'],
          ['^t', `theme:${theme.mode}`],
        ]
      }
      const items: ShortcutHint[] = raw.map(([key, label]) => ({key, label, onClick: hintAction(key)}))
      if (phase.name === 'probing') {
        shortcutsView.update(theme, items, {spinner: spinner.current(), status: phase.status})
      } else {
        shortcutsView.update(theme, items)
      }
    }

    const paintDownloadingInPlace = () => {
      if (phase.name !== 'downloading') return
      const mode: 'conv' | 'proc' | 'det' | 'indet' | 'start' =
        phase.processing && phase.conversion
          ? 'conv'
          : phase.processing
            ? 'proc'
            : phase.progress?.totalBytes
              ? 'det'
              : phase.progress
                ? 'indet'
                : 'start'

      if (mode !== activeDownloadMode) {
        renderPhase()
        return
      }

      if (mode === 'conv' && phase.conversion && activeProgressBar && activeDownloadMeta) {
        activeProgressBar.setPercent(phase.conversion.fraction)
        activeDownloadMeta.content = styled(chunk(conversionLabel(phase.conversion), {fg: paletteFor(theme).gray}))
      } else if (mode === 'det' && phase.progress?.totalBytes && activeProgressBar && activeDownloadMeta) {
        activeProgressBar.setPercent(phase.progress.downloadedBytes / phase.progress.totalBytes)
        activeDownloadMeta.content = styled(
          chunk(downloadMeta(phase.progress, sparkline.render()), {
            fg: paletteFor(theme).gray,
            dim: theme.dimSecondary,
          }),
        )
      } else if (mode === 'indet' && phase.progress && activeDownloadMeta) {
        activeDownloadMeta.content = styled(
          chunk(indeterminateMeta(phase.progress, sparkline.render()), {
            fg: paletteFor(theme).gray,
            dim: theme.dimSecondary,
          }),
        )
      }
    }

    const getFilteredHistory = (query: string) => {
      const q = query.trim().toLowerCase()
      if (!q) return historyEntries
      return historyEntries.filter(
        entry =>
          entry.url.toLowerCase().includes(q) ||
          (entry.title?.toLowerCase().includes(q) ?? false) ||
          (entry.platform?.toLowerCase().includes(q) ?? false),
      )
    }

    const renderPhase = () => {
      const selected = activeSelect?.getSelectedItem()?.value
      clearPhaseBox()
      const {columns, boxWidth, contentWidth} = getDims()

      const palette = paletteFor(theme)
      const compact =
        renderer.height < 21 ||
        ((phase.name === 'preset' || phase.name === 'picking') && columns < 68 && renderer.height < 28)
      logoGap.visible = !compact
      headerGap.visible = !compact
      footerGap.height = compact ? 1 : 2
      logoView.box.visible = !compact
      taglineNode.visible = !compact && columns >= TAGLINE.length
      platformsNode.visible = !compact && columns >= PLATFORMS_LINE.length
      const barWidth = Math.max(1, Math.min(30, columns - 7))

      if (phase.name === 'input') {
        const inputView = new TextInputView(renderer, {
          id: 'url-input',
          value: urlInput,
          placeholder: 'https://youtube.com/watch?v=…',
          width: boxWidth - 6,
          history,
          theme,
          onChange: next => {
            urlInput = next
            updateInputHint()
          },
          onSubmit: handleUrlSubmit,
          submitOnPaste: text => text.split(/\s+/).every(isProbablyUrl) || Boolean(localFile(text)),
          onTab: () => {
            if (clipboardUrl && urlInput === '') {
              urlInput = clipboardUrl
              inputView.setValue(clipboardUrl)
              updateInputHint()
            }
          },
        })
        activeInput = inputView

        phaseBox.add(
          createFramedInput(renderer, {
            id: 'input-frame',
            title: boxWidth >= 34 ? 'Paste a link or drop a video' : 'Paste a link',
            width: boxWidth,
            button: SNAG_BUTTON,
            theme,
            child: inputView.node,
            onButtonClick: () => handleUrlSubmit(urlInput),
          }),
        )

        activeInputHintNode = new TextRenderable(renderer, {
          id: 'input-hint',
          height: 1,
        })
        updateInputHint()
        phaseBox.add(activeInputHintNode)
      } else if (phase.name === 'probing') {
        const displayUrl = url.length > boxWidth - 8 ? `${url.slice(0, boxWidth - 9)}…` : url
        const urlText = new TextRenderable(renderer, {
          id: 'probing-url',
          height: 1,
          content: styled(chunk(displayUrl, {fg: paletteFor(theme).gray, dim: theme.dimSecondary})),
        })
        phaseBox.add(
          createFramedInput(renderer, {
            id: 'probing-frame',
            title: platform ? platform.label : 'Paste a link',
            width: boxWidth,
            button: SNAG_BUTTON,
            buttonDim: true,
            theme,
            child: urlText,
          }),
        )
        unsubSpinner = spinner.subscribe(frame => {
          shortcutsView.updateLeadingSpinner(frame)
        })
      } else if (phase.name === 'preset') {
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'preset-title',
            height: 1,
            content: styled(
              chunk(truncate(info?.title ?? path.basename(url), boxWidth), {fg: paletteFor(theme).primary, bold: true}),
            ),
          }),
        )
        const remote = isProbablyUrl(url)
        const discard = remote && jobFlags.keepOriginal === false
        const trimActive = jobFlags.start !== undefined || jobFlags.end !== undefined
        const pills: PillSpec[] = [
          {id: 'codec', label: optHevc ? '[h] HEVC' : '[h] MP4', active: optHevc, onClick: toggleHevc},
          {
            id: 'height',
            label: `[r] ${optHeight ? `${optHeight}p` : 'Orig'}`,
            active: Boolean(optHeight),
            onClick: cycleHeight,
          },
          {
            id: 'size',
            label: `[s] ${sizeCapLabel(optMaxSize)}`,
            active: Boolean(optMaxSize),
            onClick: cycleMaxSize,
          },
          {
            id: 'trim',
            label: `[t] ${formatTrimRange(jobFlags.start, jobFlags.end)}`,
            active: trimActive,
            onClick: () => openTrim('preset'),
          },
          {
            id: 'audio',
            label: `[a] ${audioFormat.toUpperCase()}`,
            active: audioFormat !== 'mp3',
            onClick: cycleAudioFormat,
          },
          {
            id: 'original',
            label: discard ? 'discards source' : 'keeps original',
            active: discard,
            onClick: remote
              ? () => {
                  jobFlags.keepOriginal = discard
                  renderPhase()
                }
              : undefined,
          },
        ]
        pills.push(
          {id: 'fps', label: `[f] ${optFps ? `${optFps}fps` : 'Source'}`, active: !!optFps, onClick: cycleFps},
          {id: 'mute', label: muted ? '[m] Muted' : '[m] Audio', active: muted, onClick: toggleMute},
          {id: 'gif', label: `[g] GIF ${gifLabel()}`, active: gif !== initialGif, onClick: cycleGif},
        )
        phaseBox.add(createPillRow(renderer, {id: 'preset-pills', width: contentWidth, theme, pills}))
        phaseBox.add(makeGap(renderer, 'preset-gap', 1))

        const currentPresetItems = buildPresetItems(audioFormat, !isProbablyUrl(url), gifLabel())
        const panelWidth = Math.min(44, boxWidth)
        const panel = createPanel(renderer, {
          id: 'preset-panel',
          title: 'Optimize & Export',
          width: panelWidth,
          theme,
        })
        const select = new SelectListView<ExportTarget>(renderer, {
          id: 'preset-select',
          items: currentPresetItems,
          initialIndex:
            typeof selected === 'string'
              ? Math.max(
                  0,
                  currentPresetItems.findIndex(item => item.value === selected),
                )
              : presetDefaultIndex(),
          width: panelWidth - 6,
          maxRows: renderer.height - (compact ? 10 : 18),
          theme,
          onSelect: item => handlePreset(item.value),
        })
        activeSelect = select
        panel.add(select.box)
        phaseBox.add(panel)
      } else if (phase.name === 'picking' && platform) {
        const stacked = columns < 68
        const panelWidth = stacked ? contentWidth : 38
        const leftWidth = stacked ? contentWidth : contentWidth - 41
        const downloadItems = [
          ...choices.map(choiceLabel),
          `Export transcript · ${transcript}`,
          'Download thumbnail',
          `▶ Export as GIF · ${gif.fps}fps`,
          '▶ Download & optimize…',
        ]

        const trimActive = jobFlags.start !== undefined || jobFlags.end !== undefined
        const subsLabel =
          typeof jobFlags.subs === 'string' ? `Subs: ${jobFlags.subs}` : jobFlags.subs ? 'Subs: auto' : 'Subs: off'
        const pickPills: PillSpec[] = [
          {
            id: 'trim',
            label: `[t] ${formatTrimRange(jobFlags.start, jobFlags.end)}`,
            active: trimActive,
            onClick: () => openTrim('picking'),
          },
          {id: 'subs', label: `[s] ${subsLabel}`, active: Boolean(jobFlags.subs), onClick: cycleSubs},
          {
            id: 'audio',
            label: `[a] ${audioFormat.toUpperCase()}`,
            active: audioFormat !== 'mp3',
            onClick: cycleAudioFormat,
          },
          {
            id: 'sponsor',
            label: jobFlags.sponsorBlock ? '[b] SponsorBlock' : '[b] No SB',
            active: Boolean(jobFlags.sponsorBlock),
            onClick: toggleSponsorBlock,
          },
          {
            id: 'meta',
            label: jobFlags.embedMeta ? '[m] Embed meta' : '[m] Meta: off',
            active: Boolean(jobFlags.embedMeta),
            onClick: toggleEmbedMeta,
          },
        ]
        if (info?.chapters?.length) {
          pickPills.push(
            {id: 'split', label: '[p] Split chapters', active: split, onClick: toggleSplit},
            {
              id: 'chapters',
              label: `[c] ${info.chapters.length} chapters`,
              active: false,
              onClick: openChapters,
            },
          )
        }
        pickPills.push({
          id: 'transcript',
          label: `[x] Transcript ${transcript}`,
          active: transcript !== 'txt',
          onClick: cycleTranscript,
        })
        phaseBox.add(createPillRow(renderer, {id: 'picking-pills', width: contentWidth, theme, pills: pickPills}))
        phaseBox.add(makeGap(renderer, 'picking-pills-gap', 1))

        const rowBox = new BoxRenderable(renderer, {
          id: 'picking-row',
          flexDirection: stacked ? 'column' : 'row',
          width: contentWidth,
        })
        const leftCol = new BoxRenderable(renderer, {
          id: 'picking-left',
          flexDirection: 'column',
          width: leftWidth,
          marginRight: stacked ? 0 : 3,
          paddingTop: stacked ? 0 : 1,
        })
        const titleLines = wrapText(info?.title ?? '', leftWidth).slice(0, compact ? 1 : 3)
        titleLines.forEach((line, idx) => {
          leftCol.add(
            new TextRenderable(renderer, {
              id: `picking-title-${idx}`,
              height: 1,
              content: styled(chunk(truncate(line, leftWidth), {fg: paletteFor(theme).primary, bold: true})),
            }),
          )
        })
        leftCol.add(makeGap(renderer, 'picking-gap', 1))
        const meta = `▸ ${platform.label}${info?.duration ? ` · ${formatDuration(info.duration)}` : ''}${info?.uploader ? ` · ${info.uploader}` : ''}`
        leftCol.add(
          new TextRenderable(renderer, {
            id: 'picking-meta',
            height: 1,
            content: styled(chunk(truncate(meta, leftWidth), {fg: paletteFor(theme).gray, dim: theme.dimSecondary})),
          }),
        )

        const imageUrl = info?.thumbnail
        if (!stacked && renderer.height >= 24 && imageUrl && /^(truecolor|24bit)$/i.test(process.env.COLORTERM ?? '')) {
          thumbnail ??= getFfmpeg()
            .then(binary => (binary ? loadThumbnail(imageUrl, binary) : undefined))
            .catch(() => undefined)
          void thumbnail.then(rows => {
            if (!rows || settled || leftCol.isDestroyed) return
            rows.forEach((content, index) => {
              leftCol.add(new TextRenderable(renderer, {id: `thumbnail-${index}`, height: 1, content}))
            })
            renderer.requestRender()
          })
        }
        const panel = createPanel(renderer, {
          id: 'picking-panel',
          title: 'Download',
          width: panelWidth,
          theme,
        })
        const select = new SelectListView<number>(renderer, {
          id: 'picking-select',
          items: downloadItems.map((label, index) => ({value: index, ...columnsFor(label)})),
          initialIndex: typeof selected === 'number' ? selected : 0,
          width: panelWidth - 6,
          maxRows: renderer.height - (compact ? 8 : 16) - (stacked ? titleLines.length + 2 : 0),
          theme,
          onSelect: item => handlePick(item.value),
        })
        activeSelect = select
        panel.add(select.box)
        rowBox.add(leftCol)
        rowBox.add(panel)
        phaseBox.add(rowBox)
      } else if (phase.name === 'trim') {
        const currentPhase = phase
        const trimWidth = Math.min(48, boxWidth)
        const activeVal = currentPhase.field === 'start' ? currentPhase.startText : currentPhase.endText
        const inputView = new TextInputView(renderer, {
          id: 'trim-input',
          value: activeVal,
          placeholder: currentPhase.field === 'start' ? '0:00 (blank = start)' : '1:30 (blank = end)',
          width: trimWidth - 6,
          theme,
          onChange: next => {
            if (phase.name !== 'trim') return
            if (phase.field === 'start') phase.startText = next
            else phase.endText = next
          },
          onTab: () => {
            if (phase.name !== 'trim') return
            setPhase({...phase, field: phase.field === 'start' ? 'end' : 'start', error: undefined})
          },
          onSubmit: () => {
            if (phase.name !== 'trim') return
            const sRaw = phase.startText.trim()
            const eRaw = phase.endText.trim()
            const sVal = sRaw ? parseTimestamp(sRaw) : undefined
            const eVal = eRaw ? parseTimestamp(eRaw) : undefined
            if (sRaw && sVal === undefined) {
              setPhase({...phase, error: 'Invalid start time (use e.g. 15 or 1:30)'})
              return
            }
            if (eRaw && (eVal === undefined || eVal <= 0)) {
              setPhase({...phase, error: 'Invalid end time (use e.g. 45 or 2:00)'})
              return
            }
            if (sVal !== undefined && eVal !== undefined && eVal <= sVal) {
              setPhase({...phase, error: 'End time must be after start time'})
              return
            }
            jobFlags.start = sVal
            jobFlags.end = eVal
            setPhase({name: phase.returnTo})
          },
        })
        activeInput = inputView

        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'trim-summary',
            height: 1,
            content: styled(
              chunk('Trim clip  ', {fg: palette.primary, bold: true}),
              chunk(
                `Start: ${currentPhase.startText || '0:00'}  ·  End: ${currentPhase.endText || (info?.duration ? formatDuration(info.duration) : 'end')}`,
                {fg: palette.gray},
              ),
            ),
          }),
        )
        phaseBox.add(makeGap(renderer, 'trim-gap', 1))
        phaseBox.add(
          createFramedInput(renderer, {
            id: 'trim-frame',
            title: currentPhase.field === 'start' ? 'Start time (⇥ for end)' : 'End time (⇥ for start)',
            width: trimWidth,
            theme,
            child: inputView.node,
          }),
        )
        if (currentPhase.error) {
          phaseBox.add(
            new TextRenderable(renderer, {
              id: 'trim-error',
              height: 1,
              content: styled(chunk(`✗ ${currentPhase.error}`, {fg: palette.error})),
            }),
          )
        }
      } else if (phase.name === 'chapters' && info?.chapters) {
        const panelWidth = Math.min(60, contentWidth)
        const panel = createPanel(renderer, {
          id: 'chapters-panel',
          title: `Chapters (${info.chapters.length})`,
          width: panelWidth,
          theme,
        })
        const chapterItems = info.chapters.map((ch, idx) => ({
          value: idx,
          label: ch.title || `Chapter ${idx + 1}`,
          meta: `${formatTimestamp(ch.start_time).replace(/^00:/, '')}–${formatTimestamp(ch.end_time).replace(/^00:/, '')}`,
        }))
        const select = new SelectListView<number>(renderer, {
          id: 'chapters-select',
          items: chapterItems,
          width: panelWidth - 6,
          maxRows: Math.max(4, renderer.height - (compact ? 8 : 16)),
          theme,
          onSelect: item => {
            const ch = info?.chapters?.[item.value]
            if (ch) {
              jobFlags.start = ch.start_time
              jobFlags.end = ch.end_time
            }
            setPhase({name: 'picking'})
          },
        })
        activeSelect = select
        panel.add(select.box)
        phaseBox.add(panel)
      } else if (phase.name === 'playlist') {
        const current = phase
        const panelWidth = Math.min(64, contentWidth)
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'playlist-header',
            height: 1,
            content: styled(
              chunk(truncate(current.playlist.title, panelWidth - 18), {fg: palette.primary, bold: true}),
              chunk(`  ${current.selected.size}/${current.playlist.entries.length} selected`, {fg: palette.accent}),
            ),
          }),
        )
        phaseBox.add(makeGap(renderer, 'playlist-gap', 1))
        const panel = createPanel(renderer, {
          id: 'playlist-panel',
          title: 'Playlist',
          width: panelWidth,
          theme,
        })
        const items = current.playlist.entries.map((entry: PlaylistEntry, idx: number) => ({
          value: idx,
          label: `${current.selected.has(idx) ? '[✓] ' : '[ ] '}${entry.title}`,
          meta: entry.duration ? formatDuration(entry.duration) : '',
        }))
        const select = new SelectListView<number>(renderer, {
          id: 'playlist-select',
          items,
          initialIndex: current.cursor,
          width: panelWidth - 6,
          maxRows: Math.max(4, renderer.height - (compact ? 9 : 17)),
          theme,
          onHighlight: (_, idx) => {
            if (phase.name === 'playlist') phase.cursor = idx
          },
          onSelect: () => {
            if (phase.name !== 'playlist') return
            const pl = phase
            const chosen = pl.playlist.entries.filter((_, i) => pl.selected.has(i))
            if (chosen.length > 0) startQueue(chosen.map(e => ({url: e.url, title: e.title})))
          },
        })
        activeSelect = select
        panel.add(select.box)
        phaseBox.add(panel)
      } else if (phase.name === 'queue') {
        const current = phase
        const doneCount = current.items.filter(i => i.status === 'done').length
        const errCount = current.items.filter(i => i.status === 'error').length
        const panelWidth = Math.min(68, contentWidth)
        const aggregate =
          current.items.length > 0
            ? current.items.reduce(
                (sum, item) => sum + (item.status === 'done' || item.status === 'error' ? 1 : (item.percent ?? 0)),
                0,
              ) / current.items.length
            : 1
        const headerText = current.finished
          ? `Queue complete · ${doneCount}/${current.items.length} snagged${errCount ? ` · ${errCount} failed` : ''}`
          : `Queue · ${doneCount}/${current.items.length} completed`
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'queue-header',
            height: 1,
            content: styled(
              chunk(headerText, {
                fg: current.finished ? (errCount ? palette.warning : palette.success) : palette.primary,
                bold: true,
              }),
            ),
          }),
        )
        const overallBar = new ProgressBarView(renderer, {
          id: 'queue-progress',
          width: barWidth,
          percent: aggregate,
          theme,
        })
        phaseBox.add(overallBar.node)
        phaseBox.add(makeGap(renderer, 'queue-gap', 1))
        const panel = createPanel(renderer, {
          id: 'queue-panel',
          title: 'Batch Queue',
          width: panelWidth,
          theme,
        })
        const maxRows = Math.max(4, renderer.height - (compact ? 11 : 19))
        const innerW = panelWidth - 6
        const queueSelect = new SelectListView<number>(renderer, {
          id: 'queue-select',
          items: current.items.map((item, idx) => {
            const prefix =
              item.status === 'done'
                ? '✓ '
                : item.status === 'error'
                  ? '✗ '
                  : item.status === 'active'
                    ? `${spinner.current()} `
                    : '· '
            const pctText =
              item.status === 'active' && item.percent !== null ? `${Math.round(item.percent * 100)}% ` : ''
            return {
              value: idx,
              label: `${prefix}${item.title ?? item.url}`,
              meta: `${pctText}${item.meta}`,
            }
          }),
          initialIndex: current.cursor,
          width: innerW,
          maxRows,
          theme,
          onHighlight: (_, idx) => {
            if (phase.name === 'queue') phase.cursor = idx
          },
          onSelect: item => {
            const entry = current.items[item.value]
            if (entry?.filepath) {
              const ok = openFile(entry.filepath)
              setPhase({...current, notice: ok ? 'opened file' : 'could not open file'})
            } else if (current.finished) {
              startAnother()
            }
          },
        })
        activeSelect = queueSelect
        panel.add(queueSelect.box)
        phaseBox.add(panel)
        if (current.notice) {
          phaseBox.add(
            new TextRenderable(renderer, {
              id: 'queue-notice',
              height: 1,
              content: styled(chunk(current.notice, {fg: palette.gray, dim: theme.dimSecondary})),
            }),
          )
        }
        if (!current.finished) {
          unsubSpinner = spinner.subscribe(() => {
            if (phase.name === 'queue' && !phase.finished) renderPhase()
          })
        }
      } else if (phase.name === 'settings') {
        const current = phase
        const panelWidth = Math.min(54, contentWidth)
        if (current.editing) {
          const proxy = current.editing === 'proxy'
          const inputView = new TextInputView(renderer, {
            id: 'settings-output-input',
            value: current.draft ?? activeOptions.output,
            placeholder: proxy ? 'Proxy URL (blank to clear)' : path.join(os.homedir(), 'Downloads'),
            width: panelWidth - 6,
            theme,
            onChange: next => {
              if (phase.name === 'settings') phase.draft = next
            },
            onSubmit: val => {
              const trimmed = val.trim()
              if (proxy) {
                if (trimmed && !isValidProxyUrl(trimmed)) {
                  setPhase({name: 'settings', notice: 'Invalid proxy URL'})
                  return
                }
                if (trimmed) activeOptions.proxy = trimmed
                else delete activeOptions.proxy
                persistSettings()
              } else if (trimmed) {
                const expanded = trimmed.startsWith('~') ? path.join(os.homedir(), trimmed.slice(1)) : trimmed
                activeOptions = {...activeOptions, output: path.resolve(expanded)}
                persistSettings('updated output folder')
              } else {
                setPhase({name: 'settings'})
              }
            },
          })
          activeInput = inputView
          phaseBox.add(
            createFramedInput(renderer, {
              id: 'settings-output-frame',
              title: proxy ? 'Proxy (blank to clear)' : 'Output directory',
              width: panelWidth,
              theme,
              child: inputView.node,
            }),
          )
        } else {
          const panel = createPanel(renderer, {
            id: 'settings-panel',
            title: 'Preferences',
            width: panelWidth,
            theme,
          })
          const settingItems: Array<{value: SettingKey; label: string; meta: string}> = [
            {value: 'output', label: 'Output folder', meta: shortenPath(activeOptions.output, os.homedir(), 24)},
            {value: 'cookies', label: 'Browser cookies', meta: activeOptions.cookies ?? 'none'},
            {value: 'format', label: 'Default format', meta: activeOptions.format},
            {value: 'audioFormat', label: 'Audio format', meta: activeOptions.audioFormat ?? 'mp3'},
            {
              value: 'height',
              label: 'Resolution cap',
              meta: activeOptions.height ? `${activeOptions.height}p` : 'best',
            },
            {value: 'preset', label: 'Optimize preset', meta: activeOptions.preset ?? 'balanced'},
            {value: 'sponsorBlock', label: 'SponsorBlock', meta: activeOptions.sponsorBlock ? 'on' : 'off'},
            {value: 'embedMeta', label: 'Embed metadata', meta: activeOptions.embedMeta ? 'on' : 'off'},
            {value: 'limitRate', label: 'Speed limit', meta: activeOptions.limitRate ?? 'unlimited'},
            {
              value: 'filenameStyle',
              label: 'Filename style',
              meta: FILENAME_STYLE_LABELS[activeOptions.filenameStyle ?? 'title'],
            },
            {value: 'theme', label: 'Theme', meta: themeMode},
            {
              value: 'archive',
              label: 'Download archive',
              meta:
                activeOptions.archive === DEFAULT_ARCHIVE_FILE ? 'default' : activeOptions.archive ? 'custom' : 'off',
            },
            {value: 'notify', label: 'Notifications', meta: activeOptions.notify ? 'on' : 'off'},
            {value: 'proxy', label: 'Proxy', meta: activeOptions.proxy?.replace(/\/\/.*@/, '//') ?? 'off'},
          ]
          const select = new SelectListView<SettingKey>(renderer, {
            id: 'settings-select',
            items: settingItems,
            initialIndex:
              typeof selected === 'string'
                ? Math.max(
                    0,
                    settingItems.findIndex(item => item.value === selected),
                  )
                : 0,
            width: panelWidth - 6,
            maxRows: Math.max(4, renderer.height - (compact ? 8 : 16)),
            theme,
            onSelect: item => handleSettingAction(item.value),
          })
          activeSelect = select
          panel.add(select.box)
          phaseBox.add(panel)
          if (current.notice) {
            phaseBox.add(
              new TextRenderable(renderer, {
                id: 'settings-notice',
                height: 1,
                content: styled(chunk(`✓ ${current.notice}`, {fg: palette.success})),
              }),
            )
          }
        }
      } else if (phase.name === 'history') {
        const current = phase
        const panelWidth = Math.min(64, contentWidth)
        const filtered = getFilteredHistory(current.query)
        const filterInput = new TextInputView(renderer, {
          id: 'history-filter',
          value: current.query,
          placeholder: 'Filter recent snags…',
          width: panelWidth - 6,
          theme,
          onChange: next => {
            if (phase.name === 'history') setPhase({...phase, query: next, notice: undefined})
          },
          onSubmit: () => {
            const item = (activeSelect as SelectListView<HistoryEntry> | undefined)?.getSelectedItem()
            if (item) {
              url = item.value.url
              void startProbe(item.value.url)
            }
          },
        })
        activeInput = filterInput
        phaseBox.add(
          createFramedInput(renderer, {
            id: 'history-search',
            title: `Recent (${filtered.length})`,
            width: panelWidth,
            theme,
            child: filterInput.node,
          }),
        )
        phaseBox.add(makeGap(renderer, 'history-gap', 1))
        const panel = createPanel(renderer, {
          id: 'history-panel',
          title: 'History',
          width: panelWidth,
          theme,
        })
        if (filtered.length === 0) {
          panel.add(
            new TextRenderable(renderer, {
              id: 'history-empty',
              height: 1,
              content: styled(chunk('No matching downloads', {fg: palette.gray, dim: theme.dimSecondary})),
            }),
          )
        } else {
          const select = new SelectListView<HistoryEntry>(renderer, {
            id: 'history-select',
            items: filtered.map(entry => ({
              value: entry,
              label: entry.title ?? entry.url,
              meta: [entry.platform, formatShortDate(entry.downloadedAt)].filter(Boolean).join(' · '),
            })),
            width: panelWidth - 6,
            maxRows: Math.max(4, renderer.height - (compact ? 11 : 19)),
            theme,
            onSelect: item => {
              url = item.value.url
              void startProbe(item.value.url)
            },
          })
          activeSelect = select
          panel.add(select.box)
        }
        phaseBox.add(panel)
        if (current.notice) {
          phaseBox.add(
            new TextRenderable(renderer, {
              id: 'history-notice',
              height: 1,
              content: styled(chunk(current.notice, {fg: palette.gray, dim: theme.dimSecondary})),
            }),
          )
        }
      } else if (phase.name === 'downloading') {
        const header = `${info?.title ? `${truncate(info.title, 42)} · ` : ''}${phase.choice.label}`
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'dl-header',
            height: 1,
            content: styled(chunk(header, {fg: paletteFor(theme).gray, dim: theme.dimSecondary})),
          }),
        )
        phaseBox.add(makeGap(renderer, 'dl-gap-1', 1))

        if (phase.processing && phase.conversion) {
          activeDownloadMode = 'conv'
          activeProgressBar = new ProgressBarView(renderer, {
            width: barWidth,
            percent: phase.conversion.fraction,
            theme,
          })
          activeDownloadMeta = new TextRenderable(renderer, {
            id: 'dl-meta',
            height: 1,
            content: styled(chunk(conversionLabel(phase.conversion), {fg: paletteFor(theme).gray})),
          })
          phaseBox.add(activeProgressBar.node)
          phaseBox.add(makeGap(renderer, 'dl-gap-2', 1))
          phaseBox.add(activeDownloadMeta)
        } else if (phase.processing) {
          activeDownloadMode = 'proc'
          activeProgressBar = new ProgressBarView(renderer, {width: barWidth, percent: 1, theme})
          activeDownloadSpinnerRow = new TextRenderable(renderer, {
            id: 'dl-proc',
            height: 1,
            content: styled(
              chunk(spinner.current(), {fg: paletteFor(theme).primary}),
              chunk(' processing…', {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
            ),
          })
          phaseBox.add(activeProgressBar.node)
          phaseBox.add(makeGap(renderer, 'dl-gap-2', 1))
          phaseBox.add(activeDownloadSpinnerRow)
          unsubSpinner = spinner.subscribe(frame => {
            if (activeDownloadSpinnerRow) {
              activeDownloadSpinnerRow.content = styled(
                chunk(frame, {fg: paletteFor(theme).primary}),
                chunk(' processing…', {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
              )
            }
          })
        } else if (phase.progress?.totalBytes) {
          activeDownloadMode = 'det'
          activeProgressBar = new ProgressBarView(renderer, {
            width: barWidth,
            percent: phase.progress.downloadedBytes / phase.progress.totalBytes,
            theme,
          })
          activeDownloadMeta = new TextRenderable(renderer, {
            id: 'dl-meta',
            height: 1,
            content: styled(
              chunk(downloadMeta(phase.progress, sparkline.render()), {
                fg: paletteFor(theme).gray,
                dim: theme.dimSecondary,
              }),
            ),
          })
          phaseBox.add(activeProgressBar.node)
          phaseBox.add(makeGap(renderer, 'dl-gap-2', 1))
          phaseBox.add(activeDownloadMeta)
        } else {
          activeDownloadMode = phase.progress ? 'indet' : 'start'
          const label = phase.progress
            ? indeterminateMeta(phase.progress, sparkline.render())
            : phase.refreshing
              ? 'link expired — grabbing a fresh one…'
              : 'starting download…'
          activeProgressBar = new ProgressBarView(renderer, {width: barWidth, percent: null, theme})
          activeDownloadMeta = new TextRenderable(renderer, {
            id: 'dl-meta',
            height: 1,
            content: styled(chunk(label, {fg: palette.gray, dim: theme.dimSecondary})),
          })
          phaseBox.add(activeProgressBar.node)
          phaseBox.add(makeGap(renderer, 'dl-gap-2', 1))
          phaseBox.add(activeDownloadMeta)
          unsubSpinner = spinner.subscribe(() => activeProgressBar?.advance())
        }
      } else if (phase.name === 'done') {
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'done-title',
            height: 1,
            content: styled(
              chunk(phase.filepath ? '✓ snagged! ' : '✓ skipped', {fg: palette.success, bold: true}),
              chunk(phase.filepath ? 'find your file in:' : '', {fg: paletteFor(theme).primary}),
            ),
          }),
        )
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'done-stats',
            height: 1,
            content: styled(chunk(phase.stats, {fg: palette.gray})),
          }),
        )
        if (phase.summary) {
          phaseBox.add(
            new TextRenderable(renderer, {
              id: 'done-summary',
              height: 1,
              content: styled(chunk(phase.summary, {fg: paletteFor(theme).primary})),
            }),
          )
        }
        if (phase.filepath)
          phaseBox.add(
            new TextRenderable(renderer, {
              id: 'done-path',
              height: 1,
              content: styled(
                chunk(shortenPath(phase.filepath, os.homedir(), Math.min(60, contentWidth)), {
                  fg: paletteFor(theme).gray,
                  dim: theme.dimSecondary,
                }),
              ),
            }),
          )
        if (phase.notice) {
          phaseBox.add(
            new TextRenderable(renderer, {
              id: 'done-notice',
              height: 1,
              content: styled(chunk(phase.notice, {fg: paletteFor(theme).gray, dim: theme.dimSecondary})),
            }),
          )
        }
        phaseBox.add(makeGap(renderer, 'done-gap', 1))
        const againBtn = new BoxRenderable(renderer, {
          id: 'done-again',
          onMouseOver: () => {
            againBtn.borderColor = palette.accent
          },
          onMouseOut: () => {
            againBtn.borderColor = palette.border
          },
          border: true,
          borderStyle: 'rounded',
          borderColor: paletteFor(theme).border,
          backgroundColor: themeBackground(theme),
          paddingLeft: 3,
          paddingRight: 3,
          onMouseDown: event => {
            if (event.button === 0) startAnother()
          },
        })
        againBtn.add(
          new TextRenderable(renderer, {
            id: 'done-again-label',
            height: 1,
            content: styled(chunk(DONE_LABEL, {fg: paletteFor(theme).primary, bold: true})),
          }),
        )
        phaseBox.add(againBtn)
      } else if (phase.name === 'error') {
        const errBox = new BoxRenderable(renderer, {
          id: 'error-box',
          flexDirection: 'column',
          alignItems: 'center',
          width: Math.max(10, Math.min(columns - 6, 72)),
        })
        errBox.add(
          new TextRenderable(renderer, {
            id: 'error-text',
            content: styled(chunk(`✗ ${phase.message}`, {fg: palette.error, bold: true})),
          }),
        )
        phaseBox.add(errBox)
      }

      updateShortcuts()
      renderer.requestRender()
    }

    const setPhase = (next: Phase) => {
      phase = next
      renderPhase()
    }

    const onKeyPress = (key: KeyEvent) => {
      if (!key.ctrl && !key.meta) {
        if (key.name === 'k' && canRetry()) return retryCookies()
        if (phase.name === 'preset') {
          if (key.name === 'f') return cycleFps()
          if (key.name === 'm') return toggleMute()
          if (key.name === 'g') return cycleGif()
        }
        if (phase.name === 'picking') {
          if (key.name === 'p' && info?.chapters?.length) return toggleSplit()
          if (key.name === 'x') return cycleTranscript()
        }
      }
      if (key.ctrl && key.name === 'c') {
        finish()
        return
      }
      if (key.ctrl && key.name === 't') {
        cycleTheme()
        return
      }
      if (key.name === 'escape' && phase.name !== 'input') {
        back()
        return
      }
      if ((key.name === 'return' || key.name === 'linefeed') && phase.name === 'done') {
        startAnother()
        return
      }
      if ((key.name === 'return' || key.name === 'linefeed') && phase.name === 'error') {
        resetToInput()
        return
      }
      if (phase.name === 'input') {
        if (key.ctrl && key.name === 'p') {
          openSettings()
          return
        }
        if (key.ctrl && key.name === 'r') {
          openHistory()
          return
        }
        activeInput?.handleKey(key)
        return
      }
      if (phase.name === 'trim') {
        if (!key.ctrl && !key.meta && key.name === 'c' && !phase.startText && !phase.endText) {
          jobFlags.start = undefined
          jobFlags.end = undefined
          setPhase({name: phase.returnTo})
          return
        }
        if (key.name === 'up' || key.name === 'down') {
          setPhase({...phase, field: phase.field === 'start' ? 'end' : 'start', error: undefined})
          return
        }
        activeInput?.handleKey(key)
        return
      }
      if (phase.name === 'chapters') {
        activeSelect?.handleKey(key)
        return
      }
      if (phase.name === 'playlist') {
        if (!key.ctrl && !key.meta && (key.name === 'space' || key.sequence === ' ')) {
          if (phase.selected.has(phase.cursor)) phase.selected.delete(phase.cursor)
          else phase.selected.add(phase.cursor)
          renderPhase()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 'a') {
          const pl = phase
          if (pl.selected.size === pl.playlist.entries.length) pl.selected.clear()
          else {
            for (let i = 0; i < pl.playlist.entries.length; i++) pl.selected.add(i)
          }
          renderPhase()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 'v' && hasSingleVideoId(url)) {
          void startProbe(url, true)
          return
        }
        activeSelect?.handleKey(key)
        return
      }
      if (phase.name === 'queue') {
        if (phase.finished) {
          const selectedIdx = (activeSelect as SelectListView<number> | undefined)?.getSelectedItem()?.value ?? 0
          const selectedItem = phase.items[selectedIdx]
          if (key.name === 'return' || key.name === 'linefeed') {
            startAnother()
            return
          }
          if (!key.ctrl && !key.meta && key.name === 'r') {
            retryFailedQueue()
            return
          }
          if (!key.ctrl && !key.meta && key.name === 'o' && selectedItem?.filepath) {
            const ok = openFile(selectedItem.filepath)
            setPhase({...phase, notice: ok ? 'opened file' : 'could not open file'})
            return
          }
          if (!key.ctrl && !key.meta && key.name === 'f') {
            const target = selectedItem?.filepath ?? activeOptions.output
            const ok = revealFile(target)
            setPhase({...phase, notice: ok ? 'revealed in folder' : 'could not open folder'})
            return
          }
        }
        activeSelect?.handleKey(key)
        return
      }
      if (phase.name === 'settings') {
        if (phase.editing) {
          activeInput?.handleKey(key)
          return
        }
        if (!key.ctrl && !key.meta && (key.name === 'space' || key.sequence === ' ')) {
          const item = (activeSelect as SelectListView<SettingKey> | undefined)?.getSelectedItem()
          if (item) handleSettingAction(item.value)
          return
        }
        activeSelect?.handleKey(key)
        return
      }
      if (phase.name === 'history') {
        if (key.name === 'up' || key.name === 'down') {
          activeSelect?.handleKey(key)
          return
        }
        if (phase.query === '' && !key.ctrl && !key.meta) {
          const selectedEntry = (activeSelect as SelectListView<HistoryEntry> | undefined)?.getSelectedItem()?.value
          if (selectedEntry?.filepath && key.name === 'o') {
            const ok = openFile(selectedEntry.filepath)
            setPhase({...phase, notice: ok ? 'opened file' : 'could not open file'})
            return
          }
          if (selectedEntry?.filepath && key.name === 'f') {
            const ok = revealFile(selectedEntry.filepath)
            setPhase({...phase, notice: ok ? 'revealed in folder' : 'could not open folder'})
            return
          }
          if (selectedEntry?.filepath && key.name === 'z') {
            jobFlags = {sponsorBlock: activeOptions.sponsorBlock}
            url = selectedEntry.filepath
            info = undefined
            infoJson = undefined
            showPresets()
            return
          }
        }
        activeInput?.handleKey(key)
        return
      }
      if (phase.name === 'preset') {
        if (!key.ctrl && !key.meta && key.name === 'h') {
          toggleHevc()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 'r') {
          cycleHeight()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 's') {
          cycleMaxSize()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 't') {
          openTrim('preset')
          return
        }
        if (!key.ctrl && !key.meta && key.name === 'a') {
          cycleAudioFormat()
          return
        }
        activeSelect?.handleKey(key)
        return
      }
      if (phase.name === 'picking') {
        if (!key.ctrl && !key.meta && key.name === 't') {
          openTrim('picking')
          return
        }
        if (!key.ctrl && !key.meta && key.name === 's') {
          cycleSubs()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 'a') {
          cycleAudioFormat()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 'b') {
          toggleSponsorBlock()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 'm') {
          toggleEmbedMeta()
          return
        }
        if (!key.ctrl && !key.meta && key.name === 'c' && info?.chapters?.length) {
          openChapters()
          return
        }
        activeSelect?.handleKey(key)
        return
      }
      if (phase.name === 'done' && !key.ctrl && !key.meta) {
        if (key.name === 'o') handleDoneAction('open')
        else if (key.name === 'f') handleDoneAction('reveal')
        else if (key.name === 'c') handleDoneAction('copy')
        else if (key.name === 'z') handleDoneAction('optimize')
      }
    }

    const onPaste = (event: PasteEvent) => {
      if (
        phase.name === 'input' ||
        phase.name === 'trim' ||
        phase.name === 'history' ||
        (phase.name === 'settings' && phase.editing)
      ) {
        activeInput?.handlePaste(event)
      }
    }

    const onResize = () => {
      renderPhase()
    }

    renderer.keyInput.on('keypress', onKeyPress)
    renderer.keyInput.on('paste', onPaste)
    renderer.on('resize', onResize)
    renderer.on('destroy', finish)

    paintHeader()
    renderPhase()

    if (props.initialUrl) {
      void startProbe(props.initialUrl)
    } else if (!clipboardUrl && process.stdout.isTTY) {
      // Non-blocking clipboard check after first paint so startup is instant.
      void readClipboardAsync().then(raw => {
        if (settled) return
        const clipped = raw.trim()
        if (clipped && !/\s/.test(clipped) && isProbablyUrl(clipped)) {
          clipboardUrl = clipped
          updateInputHint()
          renderer.requestRender()
        }
      })
    }
  })
}
