import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {BoxRenderable, type CliRenderer, type KeyEvent, type PasteEvent, TextRenderable} from '@opentui/core'
import {createFramedInput} from './components/framed-input.js'
import {LogoView} from './components/logo.js'
import {createPanel} from './components/panel.js'
import {ProgressBarView, SpinnerTicker} from './components/progress-bar.js'
import {SelectListView} from './components/select-list.js'
import {type ShortcutHint, ShortcutsView} from './components/shortcuts.js'
import {chunk, paletteFor, styled, themeBackground} from './components/style.js'
import {TextInputView} from './components/text-input.js'
import {openFile, readClipboardAsync, revealFile, writeClipboard} from './lib/clipboard.js'
import {conversionLabel} from './lib/commands.js'
import {formatBytes, formatDuration, formatEta, formatSpeed, shortenPath, truncate, wrapText} from './lib/format.js'
import {addToHistory, loadHistory} from './lib/history.js'
import {localFile} from './lib/local.js'
import {type OptimizeOptions, optimize, type Preset, presets} from './lib/optimize.js'
import {directChoice, type preferences} from './lib/options.js'
import {detectPlatform, isProbablyUrl, type Platform} from './lib/platforms.js'
import type {Conversion} from './lib/quicktime.js'
import {
  buildChoices,
  type DownloadChoice,
  type DownloadProgress,
  download,
  ensureYtDlp,
  findFfmpeg,
  probe,
  type VideoInfo,
} from './lib/ytdlp.js'
import {nextThemeMode, type Theme, type ThemeMode, themeFor} from './theme.js'

const YOINK_BUTTON = 'yoink'
const DONE_LABEL = '↵ yoink another'
const TAGLINE = 'yoink any video. paste. yoink. done.'
const PLATFORMS_LINE = 'youtube · x · instagram · threads · tiktok · +1800 more'

const presetItems = (Object.keys(presets) as Preset[]).map(value => ({value, label: presets[value].label}))
const HEIGHT_STEPS = [0, 1080, 720, 480] as const
const SIZE_STEPS = [undefined, 10 * 1024 ** 2, 25 * 1024 ** 2, 50 * 1024 ** 2, 100 * 1024 ** 2] as const

const choiceLabel = (choice: DownloadChoice) => `${choice.kind === 'audio' ? '♪ ' : '▶ '}${choice.label}`

function nextInCycle<T>(values: readonly T[], current: T): T {
  const index = values.indexOf(current)
  return values[(index + 1) % values.length]!
}

function partLabel(progress: DownloadProgress): string {
  return progress.totalParts > 1 ? `part ${progress.part + 1}/${progress.totalParts}  ` : ''
}

function downloadMeta(progress: DownloadProgress): string {
  const speed = progress.speed ? formatSpeed(progress.speed) : ''
  const eta = progress.eta ? `${formatEta(progress.eta)} left` : ''
  return `${partLabel(progress)}${speed.padStart(10)}  ${eta.padEnd(12)}`
}

function indeterminateMeta(progress: DownloadProgress): string {
  const bytes = formatBytes(progress.downloadedBytes)
  const speed = progress.speed ? formatSpeed(progress.speed) : ''
  return `${partLabel(progress)}${bytes.padStart(8)}  ${speed.padEnd(10)}`
}

export type Outcome = {filepath?: string; summary?: string; urls?: string[]}

type JobFlags = {
  autoOptimize?: boolean
  subs?: boolean | string
  start?: number
  end?: number
  keepOriginal?: boolean
}

type Phase =
  | {name: 'input'; warning?: string}
  | {name: 'probing'; status: string}
  | {name: 'picking'}
  | {name: 'preset'}
  | {
      name: 'downloading'
      choice: DownloadChoice
      conversion?: Conversion
      progress?: DownloadProgress
      processing: boolean
      refreshing?: boolean
    }
  | {name: 'done'; filepath: string; summary?: string; notice?: string}
  | {name: 'error'; message: string}

const HINTS: Record<Phase['name'], Array<[string, string]>> = {
  input: [
    ['↵', 'yoink'],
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
    ['↵', 'yoink'],
    ['esc', 'back'],
    ['^c', 'quit'],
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

type AppProps = {
  options: ReturnType<typeof preferences>
  optimizeOptions: OptimizeOptions
  defaultPreset?: Preset
  autoOptimize?: boolean
  subs?: boolean | string
  start?: number
  end?: number
  keepOriginal?: boolean
  initialUrl?: string
  clipboardUrl?: string
  initialThemeMode?: ThemeMode
  animatedLogo?: boolean
}

function makeGap(ctx: CliRenderer, id: string, lines = 1) {
  return new BoxRenderable(ctx, {id, height: lines, flexShrink: 0})
}

export function runApp(renderer: CliRenderer, props: AppProps): Promise<Outcome> {
  return new Promise<Outcome>(resolve => {
    let settled = false
    let outcome: Outcome = {}

    let themeMode: ThemeMode = props.initialThemeMode ?? 'auto'
    let theme: Theme = themeFor(themeMode)
    let url = props.initialUrl ?? ''
    let urlInput = ''
    let clipboardUrl = props.clipboardUrl
    let history = loadHistory()
    let platform: Platform | undefined
    let info: VideoInfo | undefined
    let choices: DownloadChoice[] = []
    let jobFlags: JobFlags = {
      autoOptimize: props.autoOptimize,
      subs: props.subs,
      start: props.start,
      end: props.end,
      keepOriginal: props.keepOriginal,
    }
    let optHevc = Boolean(props.optimizeOptions.hevc)
    let optHeight = props.optimizeOptions.height
    let optMaxSize: number | undefined = props.optimizeOptions.maxSize

    let ytdlpPath = ''
    let infoJson: string | undefined
    let abortController: AbortController | undefined
    let phase: Phase = props.initialUrl ? {name: 'probing', status: 'warming up…'} : {name: 'input'}

    // Active sub-views for keyboard delegation & in-place updates
    let activeInput: TextInputView | undefined
    let activeSelect: SelectListView<number> | SelectListView<Preset> | undefined
    let activeProgressBar: ProgressBarView | undefined
    let activeDownloadMode: 'conv' | 'proc' | 'det' | 'indet' | 'start' | undefined
    let activeDownloadMeta: TextRenderable | undefined
    let activeDownloadSpinnerRow: TextRenderable | undefined
    let activeInputHintNode: TextRenderable | undefined
    let unsubSpinner: (() => void) | undefined

    const spinner = new SpinnerTicker()

    // Warm up ffmpeg discovery in the background so downloads/optimizes never stall on it.
    let ffmpegWarmup: Promise<string | undefined> | undefined
    const getFfmpeg = () => {
      ffmpegWarmup ??= findFfmpeg()
      return ffmpegWarmup
    }

    const getDims = () => {
      const columns = renderer.width > 0 ? renderer.width : 80
      const boxWidth = Math.max(14, Math.min(64, columns - 6))
      const contentWidth = Math.max(10, Math.min(columns - 4, 78))
      return {columns, boxWidth, contentWidth}
    }

    const presetDefaultIndex = () =>
      Math.max(
        0,
        presetItems.findIndex(item => item.value === (props.defaultPreset ?? 'balanced')),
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
      id: 'yoinks-root',
      width: '100%',
      height: '100%',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: themeBackground(theme),
    })

    const centerBox = new BoxRenderable(renderer, {
      id: 'yoinks-center',
      flexDirection: 'column',
      alignItems: 'center',
      flexShrink: 0,
    })

    const logoView = new LogoView(renderer, {
      theme,
      animated: props.animatedLogo,
      onClick: () => {
        if (phase.name === 'probing' || phase.name === 'downloading') cancelRun()
        else if (phase.name === 'done') startAnother()
        else if (phase.name !== 'input') resetToInput()
      },
    })

    const taglineNode = new TextRenderable(renderer, {id: 'yoinks-tagline', height: 1})
    const platformsNode = new TextRenderable(renderer, {id: 'yoinks-platforms', height: 1})
    const phaseBox = new BoxRenderable(renderer, {
      id: 'yoinks-phase',
      flexDirection: 'column',
      alignItems: 'center',
      flexShrink: 0,
    })
    const shortcutsView = new ShortcutsView(renderer, theme)

    centerBox.add(logoView.box)
    centerBox.add(makeGap(renderer, 'gap-logo', 1))
    centerBox.add(taglineNode)
    centerBox.add(platformsNode)
    centerBox.add(makeGap(renderer, 'gap-header', 1))
    centerBox.add(phaseBox)
    centerBox.add(makeGap(renderer, 'gap-footer', 2))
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
      if (accepted) return 'from your clipboard — ↵ to yoink it'
      return ''
    }

    const updateInputHint = () => {
      if (!activeInputHintNode) return
      const text = buildInputHintText()
      activeInputHintNode.content = text
        ? styled(chunk(text, {fg: paletteFor(theme).gray, dim: theme.dimSecondary}))
        : ''
    }

    const cycleTheme = () => {
      themeMode = nextThemeMode(themeMode)
      theme = themeFor(themeMode)
      logoView.setTheme(theme)
      paintHeader()
      renderPhase()
    }

    const resetToInput = () => {
      url = ''
      urlInput = ''
      platform = undefined
      infoJson = undefined
      info = undefined
      choices = []
      setPhase({name: 'input'})
    }

    const startAnother = () => {
      jobFlags = {}
      optHevc = Boolean(props.optimizeOptions.hevc)
      optHeight = props.optimizeOptions.height
      optMaxSize = props.optimizeOptions.maxSize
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
      if (phase.name === 'preset' && info && !jobFlags.autoOptimize && isProbablyUrl(url)) {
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
      optMaxSize = nextInCycle(SIZE_STEPS, optMaxSize)
      renderPhase()
    }

    const handleDoneAction = (action: 'open' | 'reveal' | 'copy' | 'optimize') => {
      if (phase.name !== 'done') return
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
        jobFlags = {}
        url = phase.filepath
        info = undefined
        infoJson = undefined
        showPresets()
      }
    }

    const handleUrlSubmit = (value: string) => {
      const trimmed = value.trim()
      const urls = trimmed.split(/\s+/)
      if (!urls.every(isProbablyUrl)) {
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
        outcome = {urls}
        finish()
        return
      }
      url = trimmed
      void startProbe(trimmed)
    }

    const startProbe = async (targetUrl: string) => {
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
          (await ensureYtDlp(status => {
            if (!controller.signal.aborted && phase.name === 'probing') {
              phase = {name: 'probing', status}
              updateShortcuts()
            }
          }, controller.signal))
        ytdlpPath = ytdlp
        if (controller.signal.aborted) return
        phase = {name: 'probing', status: 'fetching video info…'}
        updateShortcuts()
        const probed = await probe(ytdlp, targetUrl, controller.signal, {cookies: props.options.cookies})
        if (controller.signal.aborted) return
        infoJson = probed.infoJson
        info = probed.info
        const items = buildChoices(probed.info)
        const original = directChoice({...props.options, format: 'original'})
        if (props.options.format === 'original') items.unshift(original)
        else {
          items.push(original)
          if (props.options.format === 'audio') {
            const audioIndex = items.findIndex(c => c.kind === 'audio')
            if (audioIndex > 0) items.unshift(items.splice(audioIndex, 1)[0]!)
          } else if (props.options.height) {
            items.unshift(directChoice(props.options))
          }
        }
        choices = items
        if (jobFlags.autoOptimize) showPresets()
        else setPhase({name: 'picking'})
      } catch (error) {
        if (controller.signal.aborted) return
        setPhase({name: 'error', message: error instanceof Error ? error.message : String(error)})
      }
    }

    const handlePick = (index: number) => {
      if (index === choices.length) {
        showPresets()
        return
      }
      const choice = choices[index]
      if (choice) startJob(choice)
    }

    const handlePreset = (preset: Preset) => {
      startJob(directChoice({...props.options, height: 0, format: 'original'}), preset)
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

    const startJob = (choice: DownloadChoice, compression?: Preset) => {
      const controller = new AbortController()
      abortController = controller
      const remote = isProbablyUrl(url)
      setPhase({
        name: 'downloading',
        processing: !remote,
        choice: compression ? {...choice, label: presets[compression].label} : choice,
      })
      void (async () => {
        const handlers = {
          onProgress: (progress: DownloadProgress) => {
            if (phase.name !== 'downloading') return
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
          if (compression && !ffmpegLocation) throw new Error('Missing FFmpeg')
          let filepath = url
          if (remote) {
            const base = {
              ytdlp: ytdlpPath,
              ffmpegLocation,
              url,
              choice,
              outDir: props.options.output,
              cookies: props.options.cookies,
              subs: jobFlags.subs,
              start: jobFlags.start,
              end: jobFlags.end,
            }
            try {
              filepath = await download({...base, infoJson}, handlers, controller.signal)
            } catch (error) {
              if (controller.signal.aborted) throw error
              if (phase.name === 'downloading') {
                phase = {...phase, progress: undefined, refreshing: true}
                paintDownloadingInPlace()
              }
              filepath = await download(base, handlers, controller.signal)
            }
            history = addToHistory(url)
          }
          const effectiveOptOptions: OptimizeOptions = {
            ...props.optimizeOptions,
            hevc: optHevc,
            height: optHeight,
            maxSize: optMaxSize,
            start: remote ? undefined : jobFlags.start,
            end: remote ? undefined : jobFlags.end,
            subs: Boolean(jobFlags.subs),
          }
          const result =
            compression && ffmpegLocation
              ? await optimize(
                  filepath,
                  ffmpegLocation,
                  compression,
                  effectiveOptOptions,
                  controller.signal,
                  handlers.onProcessing,
                )
              : {filepath}
          controller.signal.throwIfAborted()
          if (remote && compression && jobFlags.keepOriginal === false && result.filepath !== filepath) {
            await fs.rm(filepath, {force: true}).catch(() => {})
          }
          if (pendingProgressTimer) {
            clearTimeout(pendingProgressTimer)
            pendingProgressTimer = undefined
          }
          outcome = result
          setPhase({name: 'done', ...result})
        } catch (error) {
          if (pendingProgressTimer) {
            clearTimeout(pendingProgressTimer)
            pendingProgressTimer = undefined
          }
          if (controller.signal.aborted) return
          setPhase({name: 'error', message: error instanceof Error ? error.message : String(error)})
        }
      })()
    }

    const hintAction = (key: string): (() => void) | undefined => {
      if (key === '^c') return finish
      if (key === '^t') return cycleTheme
      if (key === 'esc') return back
      if (key === 'h' && phase.name === 'preset') return toggleHevc
      if (key === 'r' && phase.name === 'preset') return cycleHeight
      if (key === 's' && phase.name === 'preset') return cycleMaxSize
      if (key === 'o' && phase.name === 'done') return () => handleDoneAction('open')
      if (key === 'f' && phase.name === 'done') return () => handleDoneAction('reveal')
      if (key === 'c' && phase.name === 'done') return () => handleDoneAction('copy')
      if (key === 'z' && phase.name === 'done') return () => handleDoneAction('optimize')
      if (key === '↵') {
        if (phase.name === 'input') return () => handleUrlSubmit(urlInput)
        if (phase.name === 'preset') {
          return () => {
            const item = (activeSelect as SelectListView<Preset> | undefined)?.getSelectedItem()
            if (item) handlePreset(item.value)
          }
        }
        if (phase.name === 'picking') {
          return () => {
            const item = (activeSelect as SelectListView<number> | undefined)?.getSelectedItem()
            if (item) handlePick(item.value)
          }
        }
        if (phase.name === 'done') return startAnother
        if (phase.name === 'error') return resetToInput
      }
      return undefined
    }

    const updateShortcuts = () => {
      let raw: Array<[string, string]> = [...HINTS[phase.name], ['^t', `theme:${theme.mode}`]]
      if (phase.name === 'input' && history.length > 0) {
        raw = [raw[0]!, ['↑', 'history'], ...raw.slice(1)]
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
          chunk(downloadMeta(phase.progress), {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
        )
      } else if (mode === 'indet' && phase.progress && activeDownloadMeta) {
        activeDownloadMeta.content = styled(
          chunk(indeterminateMeta(phase.progress), {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
        )
      }
    }

    const renderPhase = () => {
      clearPhaseBox()
      const {columns, boxWidth, contentWidth} = getDims()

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
            title: 'Paste a link or drop a video',
            width: boxWidth,
            button: YOINK_BUTTON,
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
            button: YOINK_BUTTON,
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
        const subtitle =
          `${optHeight ? `Up to ${optHeight}p` : 'Original resolution'} · ` +
          `${optHevc ? 'HEVC MP4' : 'MP4'}` +
          `${optMaxSize ? ` · ≤ ${formatBytes(optMaxSize)}` : ''}` +
          `${jobFlags.keepOriginal === false && isProbablyUrl(url) ? ' · discards source' : ' · keeps original'}`
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'preset-subtitle',
            height: 1,
            content: styled(chunk(subtitle, {fg: paletteFor(theme).gray})),
          }),
        )
        phaseBox.add(makeGap(renderer, 'preset-gap', 1))

        const panel = createPanel(renderer, {
          id: 'preset-panel',
          title: 'Optimize',
          width: Math.min(40, boxWidth),
          theme,
        })
        const select = new SelectListView<Preset>(renderer, {
          id: 'preset-select',
          items: presetItems,
          initialIndex: presetDefaultIndex(),
          theme,
          onSelect: item => handlePreset(item.value),
        })
        activeSelect = select
        panel.add(select.box)
        phaseBox.add(panel)
      } else if (phase.name === 'picking' && platform) {
        const downloadItems = [...choices.map(choiceLabel), '▶ Download & optimize…']
        const rowBox = new BoxRenderable(renderer, {
          id: 'picking-row',
          flexDirection: 'row',
          width: contentWidth,
        })
        const leftCol = new BoxRenderable(renderer, {
          id: 'picking-left',
          flexDirection: 'column',
          flexGrow: 1,
          flexBasis: 0,
          paddingTop: 1,
          paddingRight: 3,
        })
        const titleLines = wrapText(info?.title ?? '', Math.max(10, contentWidth - 41))
        titleLines.forEach((line, idx) => {
          leftCol.add(
            new TextRenderable(renderer, {
              id: `picking-title-${idx}`,
              height: 1,
              content: styled(chunk(line, {fg: paletteFor(theme).primary, bold: true})),
            }),
          )
        })
        leftCol.add(makeGap(renderer, 'picking-gap', 1))
        const meta = `▸ ${platform.label}${info?.duration ? ` · ${formatDuration(info.duration)}` : ''}${info?.uploader ? ` · ${info.uploader}` : ''}`
        leftCol.add(
          new TextRenderable(renderer, {
            id: 'picking-meta',
            height: 1,
            content: styled(chunk(meta, {fg: paletteFor(theme).gray, dim: theme.dimSecondary})),
          }),
        )

        const panel = createPanel(renderer, {
          id: 'picking-panel',
          title: 'Download',
          width: 38,
          theme,
        })
        const select = new SelectListView<number>(renderer, {
          id: 'picking-select',
          items: downloadItems.map((label, index) => ({value: index, label})),
          theme,
          onSelect: item => handlePick(item.value),
        })
        activeSelect = select
        panel.add(select.box)
        rowBox.add(leftCol)
        rowBox.add(panel)
        phaseBox.add(rowBox)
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
          activeProgressBar = new ProgressBarView(renderer, {percent: phase.conversion.fraction, theme})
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
          activeProgressBar = new ProgressBarView(renderer, {percent: 1, theme})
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
            percent: phase.progress.downloadedBytes / phase.progress.totalBytes,
            theme,
          })
          activeDownloadMeta = new TextRenderable(renderer, {
            id: 'dl-meta',
            height: 1,
            content: styled(chunk(downloadMeta(phase.progress), {fg: paletteFor(theme).gray, dim: theme.dimSecondary})),
          })
          phaseBox.add(activeProgressBar.node)
          phaseBox.add(makeGap(renderer, 'dl-gap-2', 1))
          phaseBox.add(activeDownloadMeta)
        } else if (phase.progress) {
          activeDownloadMode = 'indet'
          activeDownloadSpinnerRow = new TextRenderable(renderer, {
            id: 'dl-indet',
            height: 1,
            content: styled(
              chunk(spinner.current(), {fg: paletteFor(theme).primary}),
              chunk(' downloading…', {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
            ),
          })
          activeDownloadMeta = new TextRenderable(renderer, {
            id: 'dl-meta',
            height: 1,
            content: styled(
              chunk(indeterminateMeta(phase.progress), {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
            ),
          })
          phaseBox.add(activeDownloadSpinnerRow)
          phaseBox.add(makeGap(renderer, 'dl-gap-2', 1))
          phaseBox.add(activeDownloadMeta)
          unsubSpinner = spinner.subscribe(frame => {
            if (activeDownloadSpinnerRow) {
              activeDownloadSpinnerRow.content = styled(
                chunk(frame, {fg: paletteFor(theme).primary}),
                chunk(' downloading…', {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
              )
            }
          })
        } else {
          activeDownloadMode = 'start'
          const label = phase.refreshing ? ' link expired — grabbing a fresh one…' : ' starting download…'
          activeProgressBar = new ProgressBarView(renderer, {percent: 0, theme})
          activeDownloadSpinnerRow = new TextRenderable(renderer, {
            id: 'dl-start',
            height: 1,
            content: styled(
              chunk(spinner.current(), {fg: paletteFor(theme).primary}),
              chunk(label, {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
            ),
          })
          phaseBox.add(activeProgressBar.node)
          phaseBox.add(makeGap(renderer, 'dl-gap-2', 1))
          phaseBox.add(activeDownloadSpinnerRow)
          unsubSpinner = spinner.subscribe(frame => {
            if (activeDownloadSpinnerRow) {
              activeDownloadSpinnerRow.content = styled(
                chunk(frame, {fg: paletteFor(theme).primary}),
                chunk(label, {fg: paletteFor(theme).gray, dim: theme.dimSecondary}),
              )
            }
          })
        }
      } else if (phase.name === 'done') {
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'done-title',
            height: 1,
            content: styled(
              chunk('✓ yoinked! ', {fg: paletteFor(theme).primary, bold: true}),
              chunk('find your file in:', {fg: paletteFor(theme).primary}),
            ),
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
        phaseBox.add(
          new TextRenderable(renderer, {
            id: 'done-path',
            height: 1,
            content: styled(
              chunk(shortenPath(phase.filepath, os.homedir(), 60), {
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
            content: styled(chunk(`✗ ${phase.message}`, {fg: paletteFor(theme).primary, bold: true})),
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
        activeSelect?.handleKey(key)
        return
      }
      if (phase.name === 'picking') {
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
      if (phase.name === 'input') {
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
