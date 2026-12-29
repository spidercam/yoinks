import os from 'node:os'
import path from 'node:path'
import {Box, Text} from 'ink'
import SelectInput, {type IndicatorProps, type ItemProps} from 'ink-select-input'
import Spinner from 'ink-spinner'
import {conversionLabel} from '../lib/commands.js'
import {formatBytes, formatDuration, formatEta, formatSpeed, shortenPath, truncate, wrapText} from '../lib/format.js'
import {localFile} from '../lib/local.js'
import type {Preset} from '../lib/optimize.js'
import {isProbablyUrl, type Platform} from '../lib/platforms.js'
import type {Conversion} from '../lib/quicktime.js'
import type {DownloadChoice, DownloadProgress, VideoInfo} from '../lib/ytdlp.js'
import {useTheme} from '../theme.js'
import {FramedInput} from './framed-input.js'
import {Panel} from './panel.js'
import {ProgressBar} from './progress-bar.js'
import {TextInput} from './text-input.js'

export const YOINK_BUTTON = 'yoink'
export const DONE_LABEL = '↵ yoink another'

// explicit blank lines — empty <Box height={1}/> spacers can collapse, and
// ink boxes default to flexShrink=1, so spacers are the first thing yoga
// crushes when content overflows the terminal
export const Gap = ({lines = 1}: {lines?: number}) => (
  <Box flexDirection="column" flexShrink={0}>
    {Array.from({length: lines}, (_, i) => (
      <Text key={i}> </Text>
    ))}
  </Box>
)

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

export function InputScreen({
  boxWidth,
  urlInput,
  onChange,
  onSubmit,
  history,
  warning,
  clipboardOffered,
  clipboardAccepted,
  clipboardUrl,
}: {
  boxWidth: number
  urlInput: string
  onChange: (value: string) => void
  onSubmit: (value: string) => void
  history: string[]
  warning?: string
  clipboardOffered: boolean
  clipboardAccepted: boolean
  clipboardUrl?: string
}) {
  const theme = useTheme()
  return (
    <Box flexDirection="column" alignItems="center">
      <FramedInput title="Paste a link or drop a video" width={boxWidth} button={YOINK_BUTTON}>
        <TextInput
          value={urlInput}
          onChange={onChange}
          onSubmit={onSubmit}
          placeholder="https://youtube.com/watch?v=…"
          width={boxWidth - 6}
          history={history}
          submitOnPaste={text => text.split(/\s+/).every(isProbablyUrl) || Boolean(localFile(text))}
          onTab={() => {
            if (clipboardOffered && clipboardUrl) onChange(clipboardUrl)
          }}
        />
      </FramedInput>
      {warning ? (
        <Text color={theme.gray} dimColor={theme.dimSecondary}>
          ✗ {warning}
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
  )
}

export function ProbingScreen({boxWidth, platform, url}: {boxWidth: number; platform?: Platform; url: string}) {
  const theme = useTheme()
  return (
    <Box flexDirection="column" alignItems="center">
      <FramedInput title={platform ? platform.label : 'Paste a link'} width={boxWidth} button={YOINK_BUTTON} buttonDim>
        <Text color={theme.gray} dimColor={theme.dimSecondary}>
          {url.length > boxWidth - 8 ? `${url.slice(0, boxWidth - 9)}…` : url}
        </Text>
      </FramedInput>
    </Box>
  )
}

export function PresetScreen({
  boxWidth,
  url,
  info,
  optHeight,
  optHevc,
  optMaxSize,
  keepOriginal,
  presetItems,
  presetIndex,
  onSelect,
  onHighlight,
}: {
  boxWidth: number
  url: string
  info?: VideoInfo
  optHeight: number
  optHevc: boolean
  optMaxSize?: number
  keepOriginal?: boolean
  presetItems: Array<{value: Preset; label: string}>
  presetIndex: number
  onSelect: (item: {value: Preset}) => void
  onHighlight: (item: {value: Preset; label: string}) => void
}) {
  const theme = useTheme()
  return (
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
          onSelect={onSelect}
          onHighlight={onHighlight}
        />
      </Panel>
    </Box>
  )
}

export function PickingScreen({
  contentWidth,
  platform,
  info,
  downloadItems,
  onSelect,
  onHighlight,
}: {
  contentWidth: number
  platform: Platform
  info?: VideoInfo
  downloadItems: string[]
  onSelect: (item: {value: number}) => void
  onHighlight: (item: {value: number}) => void
}) {
  const theme = useTheme()
  return (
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
          onSelect={onSelect}
          onHighlight={onHighlight}
        />
      </Panel>
    </Box>
  )
}

export function DownloadingScreen({
  info,
  choice,
  processing,
  conversion,
  progress,
  refreshing,
}: {
  info?: VideoInfo
  choice: DownloadChoice
  processing: boolean
  conversion?: Conversion
  progress?: DownloadProgress
  refreshing?: boolean
}) {
  const theme = useTheme()
  return (
    <Box flexDirection="column" alignItems="center">
      <Text color={theme.gray} dimColor={theme.dimSecondary}>
        {info?.title ? `${truncate(info.title, 42)} · ` : ''}
        {choice.label}
      </Text>
      <Gap />
      {/* every branch is exactly three rows — bar, gap, meta — so the layout never jumps */}
      {processing && conversion ? (
        <>
          <ProgressBar percent={conversion.fraction} />
          <Gap />
          <Text color={theme.gray}>{conversionLabel(conversion)}</Text>
        </>
      ) : processing ? (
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
      ) : progress?.totalBytes ? (
        <>
          <ProgressBar percent={progress.downloadedBytes / progress.totalBytes} />
          <Gap />
          <Text color={theme.gray} dimColor={theme.dimSecondary}>
            {downloadMeta(progress)}
          </Text>
        </>
      ) : progress ? (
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
            {indeterminateMeta(progress)}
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
              {refreshing ? ' link expired — grabbing a fresh one…' : ' starting download…'}
            </Text>
          </Text>
        </>
      )}
    </Box>
  )
}

export function DoneScreen({filepath, summary, notice}: {filepath: string; summary?: string; notice?: string}) {
  const theme = useTheme()
  return (
    <Box flexDirection="column" alignItems="center">
      <Text>
        <Text bold color={theme.primary}>
          ✓ yoinked!{' '}
        </Text>
        <Text color={theme.primary}>find your file in:</Text>
      </Text>
      {summary && <Text color={theme.primary}>{summary}</Text>}
      <Text color={theme.gray} dimColor={theme.dimSecondary}>
        {shortenPath(filepath, os.homedir(), 60)}
      </Text>
      {notice && (
        <Text color={theme.gray} dimColor={theme.dimSecondary}>
          {notice}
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
  )
}

export function ErrorScreen({columns, message}: {columns: number; message: string}) {
  const theme = useTheme()
  return (
    <Box flexDirection="column" alignItems="center" width={Math.max(10, Math.min(columns - 6, 72))}>
      <Text bold color={theme.primary}>
        ✗ {message}
      </Text>
    </Box>
  )
}
