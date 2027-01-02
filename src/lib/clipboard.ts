import {execFile, execFileSync, spawn} from 'node:child_process'
import path from 'node:path'
import {promisify} from 'node:util'

const execFileAsync = promisify(execFile)

const READ_COMMANDS: Array<[string, string[]]> =
  process.platform === 'darwin'
    ? [['pbpaste', []]]
    : process.platform === 'win32'
      ? [['powershell', ['-NoProfile', '-Command', 'Get-Clipboard']]]
      : [
          ['wl-paste', ['--no-newline']],
          ['xclip', ['-selection', 'clipboard', '-o']],
          ['xsel', ['--clipboard', '--output']],
        ]

const WRITE_COMMANDS: Array<[string, string[]]> =
  process.platform === 'darwin'
    ? [['pbcopy', []]]
    : process.platform === 'win32'
      ? [['clip', []]]
      : [
          ['wl-copy', []],
          ['xclip', ['-selection', 'clipboard']],
          ['xsel', ['--clipboard', '--input']],
        ]

export async function readClipboardAsync(): Promise<string> {
  for (const [command, args] of READ_COMMANDS) {
    try {
      const {stdout} = await execFileAsync(command, args, {encoding: 'utf8', timeout: 500})
      return stdout
    } catch {
      // tool missing or clipboard empty — try the next one
    }
  }
  return ''
}

export function writeClipboard(text: string): boolean {
  for (const [command, args] of WRITE_COMMANDS) {
    try {
      execFileSync(command, args, {input: text, timeout: 500, stdio: ['pipe', 'ignore', 'ignore']})
      return true
    } catch {
      // tool missing — try the next one
    }
  }
  return false
}

function launchDetached(command: string, args: string[]): boolean {
  try {
    const child = spawn(command, args, {detached: true, stdio: 'ignore'})
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

export function openFile(filepath: string): boolean {
  if (process.platform === 'darwin') return launchDetached('open', [filepath])
  if (process.platform === 'win32') return launchDetached('cmd', ['/c', 'start', '', filepath])
  return launchDetached('xdg-open', [filepath])
}

export function revealFile(filepath: string): boolean {
  if (process.platform === 'darwin') return launchDetached('open', ['-R', filepath])
  if (process.platform === 'win32') return launchDetached('explorer', [`/select,${filepath}`])
  return launchDetached('xdg-open', [path.dirname(filepath)])
}
