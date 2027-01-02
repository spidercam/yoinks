export const COMPLETION_SHELLS = ['zsh', 'bash', 'fish'] as const
export type CompletionShell = (typeof COMPLETION_SHELLS)[number]

export function isCompletionShell(value: unknown): value is CompletionShell {
  return typeof value === 'string' && (COMPLETION_SHELLS as readonly string[]).includes(value)
}

type FlagSpec = {
  flag: string
  description: string
  values?: readonly string[]
  argType?: 'file' | 'dir' | 'value'
}

const FLAGS: readonly FlagSpec[] = [
  {flag: '--help', description: 'Show help'},
  {flag: '--version', description: 'Show version'},
  {flag: '--doctor', description: 'Check dependencies and paths'},
  {flag: '--update', description: 'Update snag and yt-dlp'},
  {flag: '--completions', description: 'Print shell completion script', values: COMPLETION_SHELLS},
  {flag: '--theme', description: 'Color theme', values: ['auto', 'light', 'dark']},
  {flag: '--optimize', description: 'Compress files or downloads'},
  {flag: '--preset', description: 'Compression preset', values: ['light', 'balanced', 'maximum']},
  {flag: '--hevc', description: 'Use HEVC (H.265) for smaller MP4s'},
  {flag: '--max-size', description: 'Enforce maximum file size (e.g. 25MB)', argType: 'value'},
  {flag: '--fps', description: 'Cap output frame rate (e.g. 30)', argType: 'value'},
  {flag: '--mute', description: 'Strip audio track when optimizing'},
  {flag: '--gif', description: 'Export video or clip as animated GIF'},
  {flag: '--gif-fps', description: 'GIF frame rate (1-30, default 15)', argType: 'value'},
  {flag: '--gif-width', description: 'GIF max width in pixels (default 480)', argType: 'value'},
  {flag: '--no-keep-original', description: 'Remove downloaded source after optimizing'},
  {flag: '--start', description: 'Trim start timestamp (e.g. 0:15)', argType: 'value'},
  {flag: '--end', description: 'Trim end timestamp (e.g. 1:30)', argType: 'value'},
  {flag: '--subs', description: 'Download and embed subtitles'},
  {flag: '--transcript', description: 'Export subtitles/transcript only', values: ['txt', 'srt', 'vtt']},
  {flag: '--thumbnail', description: 'Download thumbnail or grab local video frame'},
  {flag: '--split-chapters', description: 'Split video into separate files per chapter'},
  {flag: '--sponsorblock', description: 'Remove SponsorBlock segments'},
  {flag: '--no-sponsorblock', description: 'Disable SponsorBlock'},
  {flag: '--embed-meta', description: 'Embed metadata and cover art'},
  {flag: '--no-embed-meta', description: 'Disable metadata embedding'},
  {flag: '--limit-rate', description: 'Cap download speed (e.g. 5M)', argType: 'value'},
  {flag: '--proxy', description: 'HTTP/SOCKS proxy URL (or none)', argType: 'value'},
  {flag: '--archive', description: 'Track downloaded IDs to skip duplicates', argType: 'file'},
  {flag: '--no-archive', description: 'Disable saved download archive'},
  {flag: '--notify', description: 'Send desktop notification on completion'},
  {flag: '--no-notify', description: 'Disable completion notifications'},
  {flag: '--json', description: 'Output machine-readable JSON'},
  {flag: '--dry-run', description: 'Probe metadata without downloading'},
  {flag: '--info', description: 'Alias for --dry-run'},
  {flag: '--template', description: 'Custom yt-dlp filename template', argType: 'value'},
  {flag: '--best', description: 'Best available resolution'},
  {flag: '--2160p', description: 'Cap resolution at 2160p (4K)'},
  {flag: '--1080p', description: 'Cap resolution at 1080p'},
  {flag: '--720p', description: 'Cap resolution at 720p'},
  {flag: '--480p', description: 'Cap resolution at 480p'},
  {flag: '--mp4', description: 'QuickTime-compatible MP4 video'},
  {flag: '--original', description: 'Keep source codecs'},
  {flag: '--audio', description: 'Audio-only download'},
  {flag: '--audio-format', description: 'Audio format', values: ['mp3', 'm4a', 'wav', 'flac']},
  {flag: '--output', description: 'Output directory', argType: 'dir'},
  {
    flag: '--cookies',
    description: 'Read browser cookies',
    values: ['safari', 'chrome', 'firefox', 'brave', 'edge', 'none'],
  },
  {flag: '--playlist', description: 'Download entire playlist'},
  {flag: '--concurrency', description: 'Parallel batch downloads (1-16)', argType: 'value'},
  {flag: '--save', description: 'Save flags as default preferences'},
]

function escapeSingleQuote(value: string): string {
  return value.replaceAll("'", "'\\''")
}

export function generateCompletions(shell: CompletionShell): string {
  if (shell === 'zsh') {
    const specs = FLAGS.map(spec => {
      const desc = escapeSingleQuote(spec.description)
      if (spec.values) {
        return `    '${spec.flag}[${desc}]:value:(${spec.values.join(' ')})'`
      }
      if (spec.argType === 'dir') {
        return `    '${spec.flag}[${desc}]:directory:_files -/'`
      }
      if (spec.argType === 'file') {
        return `    '${spec.flag}[${desc}]:file:_files'`
      }
      if (spec.argType === 'value') {
        return `    '${spec.flag}[${desc}]:value:'`
      }
      return `    '${spec.flag}[${desc}]'`
    }).join(' \\\n')

    return `#compdef snag
# Generated by snag --completions zsh

_snag() {
  _arguments -s -S \\
${specs} \\
    '*:URL or file:_files'
}

_snag "$@"
`
  }

  if (shell === 'bash') {
    const allFlags = FLAGS.map(f => f.flag).join(' ')
    const valueCases = FLAGS.filter(f => f.values || f.argType === 'dir' || f.argType === 'file')
      .map(spec => {
        if (spec.values) {
          return `    ${spec.flag})\n      COMPREPLY=( $(compgen -W "${spec.values.join(' ')}" -- "$cur") )\n      return 0\n      ;;`
        }
        if (spec.argType === 'dir') {
          return `    ${spec.flag})\n      COMPREPLY=( $(compgen -d -- "$cur") )\n      return 0\n      ;;`
        }
        return `    ${spec.flag})\n      COMPREPLY=( $(compgen -f -- "$cur") )\n      return 0\n      ;;`
      })
      .join('\n')

    return `# Generated by snag --completions bash
_snag_completions() {
  local cur prev
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"

  case "$prev" in
${valueCases}
  esac

  if [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "${allFlags}" -- "$cur") )
    return 0
  fi

  COMPREPLY=( $(compgen -f -- "$cur") )
}

complete -F _snag_completions snag
`
  }

  // fish
  const lines = FLAGS.map(spec => {
    const longName = spec.flag.slice(2)
    const desc = escapeSingleQuote(spec.description)
    if (spec.values) {
      return `complete -c snag -l ${longName} -d '${desc}' -x -a '${spec.values.join(' ')}'`
    }
    if (spec.argType === 'dir') {
      return `complete -c snag -l ${longName} -d '${desc}' -r -a '(__fish_complete_directories)'`
    }
    if (spec.argType === 'file') {
      return `complete -c snag -l ${longName} -d '${desc}' -r -F`
    }
    if (spec.argType === 'value') {
      return `complete -c snag -l ${longName} -d '${desc}' -r`
    }
    return `complete -c snag -l ${longName} -d '${desc}'`
  })

  return `# Generated by snag --completions fish\n${lines.join('\n')}\n`
}
