import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {Box, Text, useApp, useInput, useWindowSize} from 'ink'
import SelectInput, {type IndicatorProps, type ItemProps} from 'ink-select-input'
import Spinner from 'ink-spinner'
import {useCallback, useEffect, useRef, useState} from 'react'
import {FramedInput} from './components/framed-input.js'
import {FullScreen} from './components/fullscreen.js'
import {Logo} from './components/logo.js'
import {Panel} from './components/panel.js'
import {ProgressBar} from './components/progress-bar.js'
import {Shortcuts} from './components/shortcuts.js'
import {TextInput} from './components/text-input.js'
import {type ClickTarget, clickTargetAt, findFrameRow, frameRowSpan} from './lib/click-map.js'
import {openFile, revealFile, writeClipboard} from './lib/clipboard.js'
import {conversionLabel} from './lib/commands.js'
import {formatBytes, formatDuration, formatEta, formatSpeed, shortenPath, truncate, wrapText} from './lib/format.js'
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
const YOINK_BUTTON = 'yoink'
const DONE_LABEL = '↵ yoink another'
const TAGLINE = 'yoink any video. paste. yoink. done.'

const choiceLabel = (choice: DownloadChoice) => `${choice.kind === 'audio' ? '♪ ' : '▶ '}${choice.label}`

function nextInCycle<T>(values: readonly T[], current: T): T {
  const index = values.indexOf(current)
  return values[(index + 1) % values.length]!
}

function ChoiceIndicator({isSelected}: IndicatorProps) {
  const theme = useTheme()
  return (
    <Box marginRight={1}>
      <Text color={theme.primary}>{isSelected ? '❯' : ' '}</Text>
    </Box>
  )
}

function ChoiceItem({isSelected, label}: ItemProps) {
  const theme = useTheme()
  return (
    <Text color={theme.primary} bold={isSelected}>
      {label}
    </Text>
  )
}

// explicit blank lines — empty <Box height={1}/> spacers can collapse, and
// ink boxes default to flexShrink=1, so spacers are the first thing yoga
// crushes when content overflows the terminal
const Gap = ({lines = 1}: {lines?: number}) => (
  <Box flexDirection="column" flexShrink={0}>
    {Array.from({length: lines}, (_, i) => (
      <Text key={i}> </Text>
    ))}
  </Box>
)

// fixed-width slots — the centered line must not change width as values tick,
// otherwise the whole layout shifts on every progress update
function partLabel(progress: DownloadProgress): string {
  // explains the bar resetting between files (video, then audio)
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
        if (autoOptimize) showPresets()
        else setPhase({name: 'picking'})
      } catch (error) {
        if (controller.signal.aborted) return
        setPhase({name: 'error', message: error instanceof Error ? error.message : String(error)})
      }
    },
    [options, autoOptimize, showPresets],
  )

  useEffect(() => {
    if (initialUrl) void startProbe(initialUrl)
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

  const cancelRun = useCallback(() => {
    abortRef.current?.abort()
    resetToInput()
    setUrlInput(url) // keep the link around so a cancel isn't destructive
  }, [resetToInput, url])

  const back = () => {
    if (phase.name === 'preset' && info && !autoOptimize && isProbablyUrl(url)) {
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
      if (key.return && (phase.name === 'error' || phase.name === 'done')) {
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
            subs,
            start,
            end,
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
          start: remote ? undefined : start,
          end: remote ? undefined : end,
          subs: Boolean(subs),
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
        if (remote && compression && keepOriginal === false && result.filepath !== filepath) {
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
      if (phase.name === 'error' || phase.name === 'done') return resetToInput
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
    clickTargets.push({match: DONE_LABEL, padX: 4, padY: 1, action: resetToInput})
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
        <Box flexDirection="column" alignItems="center">
          <FramedInput title="Paste a link or drop a video" width={boxWidth} button={YOINK_BUTTON}>
            <TextInput
              value={urlInput}
              onChange={setUrlInput}
              onSubmit={handleUrlSubmit}
              placeholder="https://youtube.com/watch?v=…"
              width={boxWidth - 6}
              history={history}
              submitOnPaste={text => text.split(/\s+/).every(isProbablyUrl) || Boolean(localFile(text))}
              onTab={() => {
                if (clipboardOffered) setUrlInput(clipboardUrl!)
              }}
            />
          </FramedInput>
          {phase.warning ? (
            <Text color={theme.gray} dimColor={theme.dimSecondary}>
              ✗ {phase.warning}
            </Text>
          ) : clipboardOffered ? (
            <Text color={theme.gray} dimColor={theme.dimSecondary}>
              link in your clipboard — ⇥ to paste it
            </Text>
          ) : clipboardAccepted ? (
            <Text color={theme.gray} dimColor={theme.dimSecondary}>
              from your clipboard — ↵ to yoink it
            </Text>
          ) : null}
        </Box>
      )}

      {phase.name === 'probing' && (
        <Box flexDirection="column" alignItems="center">
          <FramedInput
            title={platform ? platform.label : 'Paste a link'}
            width={boxWidth}
            button={YOINK_BUTTON}
            buttonDim
          >
            <Text color={theme.gray} dimColor={theme.dimSecondary}>
              {url.length > boxWidth - 8 ? `${url.slice(0, boxWidth - 9)}…` : url}
            </Text>
          </FramedInput>
        </Box>
      )}

      {phase.name === 'preset' && (
        <Box flexDirection="column" alignItems="center">
          <Text bold color={theme.primary}>
            {truncate(info?.title ?? path.basename(url), boxWidth)}
          </Text>
          <Text color={theme.gray}>
            {optHeight ? `Up to ${optHeight}p` : 'Original resolution'}
            {' · '}
            {optHevc ? 'HEVC MP4' : 'MP4'}
            {optMaxSize ? ` · ≤ ${formatBytes(optMaxSize)}` : ''}
            {keepOriginal === false && isProbablyUrl(url) ? ' · discards source' : ' · keeps original'}
          </Text>
          <Gap />
          <Panel title="Optimize" width={Math.min(40, boxWidth)}>
            <SelectInput
              indicatorComponent={ChoiceIndicator}
              itemComponent={ChoiceItem}
              items={presetItems}
              initialIndex={presetIndex}
              onSelect={handlePreset}
              onHighlight={item => (highlightRef.current = presetItems.indexOf(item))}
            />
          </Panel>
        </Box>
      )}

      {phase.name === 'picking' && platform && (
        <Box width={contentWidth}>
          <Box flexDirection="column" flexGrow={1} flexBasis={0} paddingTop={1} paddingRight={3}>
            {/* wrapped by hand so continuation lines stay flush left —
                ink's wrapping keeps the break's space as a 1-cell indent */}
            {wrapText(info?.title ?? '', Math.max(10, contentWidth - 41)).map((line, index) => (
              <Text key={index} bold color={theme.primary}>
                {line}
              </Text>
            ))}
            <Gap />
            <Text color={theme.gray} dimColor={theme.dimSecondary}>
              ▸ {platform.label}
              {info?.duration ? ` · ${formatDuration(info.duration)}` : ''}
              {info?.uploader ? ` · ${info.uploader}` : ''}
            </Text>
          </Box>
          <Panel title="Download" width={38}>
            <SelectInput
              indicatorComponent={ChoiceIndicator}
              itemComponent={ChoiceItem}
              items={downloadItems.map((label, index) => ({
                key: String(index),
                label,
                value: index,
              }))}
              onSelect={handlePick}
              onHighlight={item => (highlightRef.current = item.value)}
            />
          </Panel>
        </Box>
      )}

      {phase.name === 'downloading' && (
        <Box flexDirection="column" alignItems="center">
          <Text color={theme.gray} dimColor={theme.dimSecondary}>
            {info?.title ? `${truncate(info.title, 42)} · ` : ''}
            {phase.choice.label}
          </Text>
          <Gap />
          {/* every branch is exactly three rows — bar, gap, meta — so the layout never jumps */}
          {phase.processing && phase.conversion ? (
            <>
              <ProgressBar percent={phase.conversion.fraction} />
              <Gap />
              <Text color={theme.gray}>{conversionLabel(phase.conversion)}</Text>
            </>
          ) : phase.processing ? (
            <>
              <ProgressBar percent={1} />
              <Gap />
              <Text>
                <Text color={theme.primary}>
                  <Spinner type="dots" />
                </Text>
                <Text color={theme.gray} dimColor={theme.dimSecondary}>
                  {' '}
                  processing…
                </Text>
              </Text>
            </>
          ) : phase.progress?.totalBytes ? (
            <>
              <ProgressBar percent={phase.progress.downloadedBytes / phase.progress.totalBytes} />
              <Gap />
              <Text color={theme.gray} dimColor={theme.dimSecondary}>
                {downloadMeta(phase.progress)}
              </Text>
            </>
          ) : phase.progress ? (
            <>
              <Text>
                <Text color={theme.primary}>
                  <Spinner type="dots" />
                </Text>
                <Text color={theme.gray} dimColor={theme.dimSecondary}>
                  {' '}
                  downloading…
                </Text>
              </Text>
              <Gap />
              <Text color={theme.gray} dimColor={theme.dimSecondary}>
                {indeterminateMeta(phase.progress)}
              </Text>
            </>
          ) : (
            <>
              <ProgressBar percent={0} />
              <Gap />
              <Text>
                <Text color={theme.primary}>
                  <Spinner type="dots" />
                </Text>
                <Text color={theme.gray} dimColor={theme.dimSecondary}>
                  {phase.refreshing ? ' link expired — grabbing a fresh one…' : ' starting download…'}
                </Text>
              </Text>
            </>
          )}
        </Box>
      )}

      {phase.name === 'done' && (
        <Box flexDirection="column" alignItems="center">
          <Text>
            <Text bold color={theme.primary}>
              ✓ yoinked!{' '}
            </Text>
            <Text color={theme.primary}>find your file in:</Text>
          </Text>
          {phase.summary && <Text color={theme.primary}>{phase.summary}</Text>}
          <Text color={theme.gray} dimColor={theme.dimSecondary}>
            {shortenPath(phase.filepath, os.homedir(), 60)}
          </Text>
          {phase.notice && (
            <Text color={theme.gray} dimColor={theme.dimSecondary}>
              {phase.notice}
            </Text>
          )}
          <Gap />
          <Box
            borderStyle="round"
            borderColor={theme.gray}
            borderDimColor={theme.dimSecondary}
            borderBackgroundColor={theme.background}
            paddingX={3}
          >
            <Text bold color={theme.primary}>
              {DONE_LABEL}
            </Text>
          </Box>
        </Box>
      )}

      {phase.name === 'error' && (
        <Box flexDirection="column" alignItems="center" width={Math.max(10, Math.min(columns - 6, 72))}>
          <Text bold color={theme.primary}>
            ✗ {phase.message}
          </Text>
        </Box>
      )}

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
