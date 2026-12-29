import fs from 'node:fs/promises'
import {Text, useApp, useInput, useWindowSize} from 'ink'
import Spinner from 'ink-spinner'
import {useCallback, useEffect, useRef, useState} from 'react'
import {FullScreen} from './components/fullscreen.js'
import {Logo} from './components/logo.js'
import {
  DONE_LABEL,
  DoneScreen,
  DownloadingScreen,
  ErrorScreen,
  Gap,
  InputScreen,
  PickingScreen,
  PresetScreen,
  ProbingScreen,
  YOINK_BUTTON,
} from './components/screens.js'
import {Shortcuts} from './components/shortcuts.js'
import {type ClickTarget, clickTargetAt, findFrameRow, frameRowSpan} from './lib/click-map.js'
import {openFile, revealFile, writeClipboard} from './lib/clipboard.js'
import {addToHistory, loadHistory} from './lib/history.js'
import {localFile} from './lib/local.js'
import {type OptimizeOptions, optimize, type Preset, presets} from './lib/optimize.js'
import {directChoice, type preferences} from './lib/options.js'
import {detectPlatform, isProbablyUrl, type Platform} from './lib/platforms.js'
import type {Conversion} from './lib/quicktime.js'
import {useMouseClick} from './lib/use-mouse-click.js'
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
import {nextThemeMode, type ThemeMode, ThemeProvider, useTheme} from './theme.js'

const presetItems = (Object.keys(presets) as Preset[]).map(value => ({value, label: presets[value].label}))
const HEIGHT_STEPS = [0, 1080, 720, 480] as const
const SIZE_STEPS = [undefined, 10 * 1024 ** 2, 25 * 1024 ** 2, 50 * 1024 ** 2, 100 * 1024 ** 2] as const
const TAGLINE = 'yoink any video. paste. yoink. done.'

const choiceLabel = (choice: DownloadChoice) => `${choice.kind === 'audio' ? '♪ ' : '▶ '}${choice.label}`

function nextInCycle<T>(values: readonly T[], current: T): T {
  const index = values.indexOf(current)
  return values[(index + 1) % values.length]!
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
  onOutcome: (outcome: Outcome) => void
}

export function App({initialThemeMode = 'auto', ...props}: AppProps) {
  const [themeMode, setThemeMode] = useState(initialThemeMode)
  const cycleTheme = useCallback(() => {
    setThemeMode(nextThemeMode)
  }, [])

  return (
    <ThemeProvider mode={themeMode}>
      <AppContent {...props} cycleTheme={cycleTheme} />
    </ThemeProvider>
  )
}

function AppContent({
  options,
  optimizeOptions,
  defaultPreset,
  autoOptimize,
  subs,
  start,
  end,
  keepOriginal,
  initialUrl,
  clipboardUrl,
  onOutcome,
  cycleTheme,
}: {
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
  onOutcome: (outcome: Outcome) => void
  cycleTheme: () => void
}) {
  const theme = useTheme()
  const {exit} = useApp()
  const windowSize = useWindowSize()
  const [url, setUrl] = useState(initialUrl ?? '')
  const [urlInput, setUrlInput] = useState('')
  const [history, setHistory] = useState(loadHistory)
  const [platform, setPlatform] = useState<Platform>()
  const [info, setInfo] = useState<VideoInfo>()
  const [choices, setChoices] = useState<DownloadChoice[]>([])
  const [jobFlags, setJobFlags] = useState<JobFlags>({autoOptimize, subs, start, end, keepOriginal})
  const [optHevc, setOptHevc] = useState(Boolean(optimizeOptions.hevc))
  const [optHeight, setOptHeight] = useState(optimizeOptions.height)
  const [optMaxSize, setOptMaxSize] = useState<number | undefined>(optimizeOptions.maxSize)
  const ytdlpRef = useRef('')
  const highlightRef = useRef(0) // choice under the cursor, for the ↵ hint click
  const infoJsonRef = useRef<string | undefined>(undefined)
  const abortRef = useRef<AbortController | undefined>(undefined)
  const [phase, setPhase] = useState<Phase>(initialUrl ? {name: 'probing', status: 'warming up…'} : {name: 'input'})

  const columns = windowSize.columns > 0 ? windowSize.columns : 80
  const boxWidth = Math.max(14, Math.min(64, columns - 6))
  const contentWidth = Math.max(10, Math.min(columns - 4, 78))

  const presetIndex = Math.max(
    0,
    presetItems.findIndex(item => item.value === (defaultPreset ?? 'balanced')),
  )
  const showPresets = useCallback(() => {
    highlightRef.current = presetIndex
    setPhase({name: 'preset'})
  }, [presetIndex])

  useEffect(() => () => abortRef.current?.abort(), [])

  const startProbe = useCallback(
    async (targetUrl: string) => {
      if (!isProbablyUrl(targetUrl)) {
        showPresets()
        return
      }
      const controller = new AbortController()
      abortRef.current = controller
      setPlatform(detectPlatform(targetUrl))
      setPhase({name: 'probing', status: 'warming up…'})
      try {
        const ytdlp =
          ytdlpRef.current || (await ensureYtDlp(status => setPhase({name: 'probing', status}), controller.signal))
        ytdlpRef.current = ytdlp
        if (controller.signal.aborted) return
        setPhase({name: 'probing', status: 'fetching video info…'})
        const {info: videoInfo, infoJson} = await probe(ytdlp, targetUrl, controller.signal, {
          cookies: options.cookies,
        })
        if (controller.signal.aborted) return
        infoJsonRef.current = infoJson
        setInfo(videoInfo)
        const items = buildChoices(videoInfo)
        const original = directChoice({...options, format: 'original'})
        if (options.format === 'original') items.unshift(original)
        else {
          items.push(original)
          if (options.format === 'audio') {
            const audioIndex = items.findIndex(c => c.kind === 'audio')
            if (audioIndex > 0) items.unshift(items.splice(audioIndex, 1)[0]!)
          } else if (options.height) items.unshift(directChoice(options))
        }
        setChoices(items)
        highlightRef.current = 0
        if (jobFlags.autoOptimize) showPresets()
        else setPhase({name: 'picking'})
      } catch (error) {
        if (controller.signal.aborted) return
        setPhase({name: 'error', message: error instanceof Error ? error.message : String(error)})
      }
    },
    [options, jobFlags.autoOptimize, showPresets],
  )

  const initialProbeRan = useRef(false)
  useEffect(() => {
    if (initialUrl && !initialProbeRan.current) {
      initialProbeRan.current = true
      void startProbe(initialUrl)
    }
  }, [initialUrl, startProbe])

  const resetToInput = useCallback(() => {
    setUrl('')
    setUrlInput('')
    setPlatform(undefined)
    infoJsonRef.current = undefined
    setInfo(undefined)
    setChoices([])
    setPhase({name: 'input'})
  }, [])

  // Clear one-shot launch flags (trim range, subs, keepOriginal, autoOptimize)
  // when starting another unrelated download from the done screen.
  const startAnother = useCallback(() => {
    setJobFlags({})
    setOptHevc(Boolean(optimizeOptions.hevc))
    setOptHeight(optimizeOptions.height)
    setOptMaxSize(optimizeOptions.maxSize)
    resetToInput()
  }, [optimizeOptions.hevc, optimizeOptions.height, optimizeOptions.maxSize, resetToInput])

  const cancelRun = useCallback(() => {
    abortRef.current?.abort()
    resetToInput()
    setUrlInput(url) // keep the link around so a cancel isn't destructive
  }, [resetToInput, url])

  const back = () => {
    if (phase.name === 'preset' && info && !jobFlags.autoOptimize && isProbablyUrl(url)) {
      highlightRef.current = 0
      setPhase({name: 'picking'})
    } else if (phase.name === 'probing' || phase.name === 'downloading' || phase.name === 'preset') cancelRun()
    else resetToInput()
  }

  const toggleHevc = () => setOptHevc(prev => !prev)
  const cycleHeight = () => setOptHeight(prev => nextInCycle(HEIGHT_STEPS, prev))
  const cycleMaxSize = () => setOptMaxSize(prev => nextInCycle(SIZE_STEPS, prev))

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
      setJobFlags({})
      setUrl(phase.filepath)
      setInfo(undefined)
      infoJsonRef.current = undefined
      showPresets()
    }
  }

  useInput(
    (input, key) => {
      if (key.ctrl && input === 't') {
        cycleTheme()
        return
      }
      if (key.escape && phase.name !== 'input') {
        back()
        return
      }
      if (key.return && phase.name === 'done') {
        startAnother()
        return
      }
      if (key.return && phase.name === 'error') {
        resetToInput()
        return
      }
      if (phase.name === 'preset') {
        if (input === 'h') toggleHevc()
        else if (input === 'r') cycleHeight()
        else if (input === 's') cycleMaxSize()
        return
      }
      if (phase.name === 'done') {
        if (input === 'o') handleDoneAction('open')
        else if (input === 'f') handleDoneAction('reveal')
        else if (input === 'c') handleDoneAction('copy')
        else if (input === 'z') handleDoneAction('optimize')
      }
    },
    {isActive: Boolean(process.stdin.isTTY)},
  )

  const handleUrlSubmit = (value: string) => {
    const trimmed = value.trim()
    const urls = trimmed.split(/\s+/)
    if (!urls.every(isProbablyUrl)) {
      const file = localFile(trimmed)
      if (file) {
        setUrl(file)
        showPresets()
      } else setPhase({name: 'input', warning: 'paste a full URL or drop an existing video file'})
      return
    }
    if (urls.length > 1) {
      onOutcome({urls})
      exit()
      return
    }
    setUrl(trimmed)
    void startProbe(trimmed)
  }

  const clipboardOffered = Boolean(clipboardUrl) && urlInput === ''
  const clipboardAccepted = Boolean(clipboardUrl) && urlInput === clipboardUrl

  const downloadItems = [...choices.map(choiceLabel), '▶ Download & optimize…']
  const handlePick = (item: {value: number}) => {
    if (item.value === choices.length) return showPresets()
    startJob(choices[item.value]!)
  }
  const handlePreset = (item: {value: Preset}) => {
    startJob(directChoice({...options, height: 0, format: 'original'}), item.value)
  }
  const startJob = (choice: DownloadChoice, compression?: Preset) => {
    const controller = new AbortController()
    abortRef.current = controller
    const remote = isProbablyUrl(url)
    setPhase({
      name: 'downloading',
      processing: !remote,
      choice: compression ? {...choice, label: presets[compression].label} : choice,
    })
    void (async () => {
      const handlers = {
        onProgress: (progress: DownloadProgress) =>
          setPhase(prev => (prev.name === 'downloading' ? {...prev, progress, processing: false} : prev)),
        onProcessing: (conversion?: Conversion) =>
          setPhase(prev => (prev.name === 'downloading' ? {...prev, processing: true, conversion} : prev)),
      }
      try {
        const ffmpegLocation = await findFfmpeg()
        controller.signal.throwIfAborted()
        if (compression && !ffmpegLocation) throw new Error('Missing FFmpeg')
        let filepath = url
        if (remote) {
          const base = {
            ytdlp: ytdlpRef.current,
            ffmpegLocation,
            url,
            choice,
            outDir: options.output,
            cookies: options.cookies,
            subs: jobFlags.subs,
            start: jobFlags.start,
            end: jobFlags.end,
          }
          try {
            // reuse the probe's metadata — starts immediately instead of re-extracting
            filepath = await download({...base, infoJson: infoJsonRef.current}, handlers, controller.signal)
          } catch (error) {
            if (controller.signal.aborted) throw error
            // media urls in the cached info can expire — retry with a fresh extraction
            setPhase(prev => (prev.name === 'downloading' ? {...prev, progress: undefined, refreshing: true} : prev))
            filepath = await download(base, handlers, controller.signal)
          }
          setHistory(addToHistory(url))
        }
        const effectiveOptOptions: OptimizeOptions = {
          ...optimizeOptions,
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
        onOutcome(result)
        setPhase({name: 'done', ...result})
      } catch (error) {
        if (controller.signal.aborted) return
        setPhase({name: 'error', message: error instanceof Error ? error.message : String(error)})
      }
    })()
  }

  let hints: Array<[string, string]> = [...HINTS[phase.name], ['^t', `theme:${theme.mode}`]]
  if (phase.name === 'input' && history.length > 0) {
    hints = [hints[0]!, ['↑', 'history'], ...hints.slice(1)]
  }

  // Anything a mouse user would expect to press is clickable. Targets are
  // found by their text in the rendered frame (see lib/click-map.ts), so
  // there is no layout math to keep in sync.
  const hintAction = (key: string): (() => void) | undefined => {
    if (key === '^c') return () => exit()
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
      if (phase.name === 'preset') return () => handlePreset(presetItems[highlightRef.current]!)
      if (phase.name === 'picking') return () => handlePick({value: highlightRef.current})
      if (phase.name === 'done') return startAnother
      if (phase.name === 'error') return resetToInput
    }
    return undefined // ↑↓ / ↑ stay keyboard-only
  }
  const clickTargets: ClickTarget[] = []
  if (phase.name === 'input') {
    // the frame button rows above/below the label are part of the button
    clickTargets.push({match: `  ${YOINK_BUTTON}  `, padY: 1, action: () => handleUrlSubmit(urlInput)})
  }
  if (phase.name === 'picking') {
    for (const [index, label] of downloadItems.entries()) {
      clickTargets.push({match: label, action: () => handlePick({value: index})})
    }
  }
  if (phase.name === 'preset') {
    for (const item of presetItems) {
      clickTargets.push({match: item.label, action: () => handlePreset(item)})
    }
  }
  if (phase.name === 'done') {
    clickTargets.push({match: DONE_LABEL, padX: 4, padY: 1, action: startAnother})
  }
  for (const [key, label] of hints) {
    const action = hintAction(key)
    if (action) clickTargets.push({match: `${key} ${label}`, action})
  }

  useMouseClick((x, y) => {
    // the logo takes you home — it's the 3 rows one gap above the tagline
    const taglineRow = findFrameRow(TAGLINE)
    if (taglineRow > 3 && y - 1 >= taglineRow - 4 && y - 1 <= taglineRow - 2) {
      const span = frameRowSpan(y - 1)
      if (span && x >= span[0] - 1 && x <= span[1] + 1) {
        if (phase.name === 'probing' || phase.name === 'downloading') cancelRun()
        else if (phase.name === 'done') startAnother()
        else if (phase.name !== 'input') resetToInput()
        return
      }
    }
    clickTargetAt(x, y, clickTargets)?.action()
  }, Boolean(process.stdin.isTTY))

  return (
    <FullScreen>
      <Logo />
      <Gap />
      <Text color={theme.primary}>{TAGLINE}</Text>
      <Text color={theme.gray} dimColor={theme.dimSecondary}>
        youtube · x · instagram · threads · tiktok · +1800 more
      </Text>
      <Gap />

      {phase.name === 'input' && (
        <InputScreen
          boxWidth={boxWidth}
          urlInput={urlInput}
          onChange={setUrlInput}
          onSubmit={handleUrlSubmit}
          history={history}
          warning={phase.warning}
          clipboardOffered={clipboardOffered}
          clipboardAccepted={clipboardAccepted}
          clipboardUrl={clipboardUrl}
        />
      )}

      {phase.name === 'probing' && <ProbingScreen boxWidth={boxWidth} platform={platform} url={url} />}

      {phase.name === 'preset' && (
        <PresetScreen
          boxWidth={boxWidth}
          url={url}
          info={info}
          optHeight={optHeight}
          optHevc={optHevc}
          optMaxSize={optMaxSize}
          keepOriginal={jobFlags.keepOriginal}
          presetItems={presetItems}
          presetIndex={presetIndex}
          onSelect={handlePreset}
          onHighlight={item => (highlightRef.current = presetItems.indexOf(item))}
        />
      )}

      {phase.name === 'picking' && platform && (
        <PickingScreen
          contentWidth={contentWidth}
          platform={platform}
          info={info}
          downloadItems={downloadItems}
          onSelect={handlePick}
          onHighlight={item => (highlightRef.current = item.value)}
        />
      )}

      {phase.name === 'downloading' && (
        <DownloadingScreen
          info={info}
          choice={phase.choice}
          processing={phase.processing}
          conversion={phase.conversion}
          progress={phase.progress}
          refreshing={phase.refreshing}
        />
      )}

      {phase.name === 'done' && <DoneScreen filepath={phase.filepath} summary={phase.summary} notice={phase.notice} />}

      {phase.name === 'error' && <ErrorScreen columns={columns} message={phase.message} />}

      {hints.length > 0 ? (
        <>
          <Gap lines={2} />
          <Shortcuts
            items={hints}
            leading={
              phase.name === 'probing' ? (
                <Text>
                  <Text color={theme.primary}>
                    <Spinner type="dots" />
                  </Text>
                  <Text color={theme.gray} dimColor={theme.dimSecondary}>
                    {' '}
                    {phase.status}
                  </Text>
                </Text>
              ) : undefined
            }
          />
        </>
      ) : null}
    </FullScreen>
  )
}
