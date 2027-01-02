import {spawn} from 'node:child_process'

export type NotificationOptions = {
  title: string
  body: string
  platform?: NodeJS.Platform
}

function escapeAppleScript(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', ' ')
}

function escapePowerShell(value: string): string {
  return value.replaceAll("'", "''").replaceAll('\n', ' ')
}

export function buildNotificationCommand(opts: NotificationOptions): {command: string; args: string[]} | undefined {
  const platform = opts.platform ?? process.platform
  const title = opts.title.trim() || 'snag'
  const body = opts.body.trim()
  if (!body) return undefined

  if (platform === 'darwin') {
    const script = `display notification "${escapeAppleScript(body)}" with title "${escapeAppleScript(title)}"`
    return {command: 'osascript', args: ['-e', script]}
  }

  if (platform === 'linux') {
    return {command: 'notify-send', args: [title, body]}
  }

  if (platform === 'win32') {
    const ps = [
      '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;',
      '$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);',
      `$t.GetElementsByTagName('text').Item(0).AppendChild($t.CreateTextNode('${escapePowerShell(title)}')) | Out-Null;`,
      `$t.GetElementsByTagName('text').Item(1).AppendChild($t.CreateTextNode('${escapePowerShell(body)}')) | Out-Null;`,
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('snag').Show([Windows.UI.Notifications.ToastNotification]::new($t))",
    ].join(' ')
    return {command: 'powershell', args: ['-NoProfile', '-Command', ps]}
  }

  return undefined
}

/**
 * Send a best-effort native desktop notification without blocking exit.
 */
export function sendNotification(opts: NotificationOptions): boolean {
  const cmd = buildNotificationCommand(opts)
  if (!cmd) return false
  try {
    const child = spawn(cmd.command, cmd.args, {detached: true, stdio: 'ignore'})
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}
