import assert from 'node:assert/strict'
import test from 'node:test'
import {buildNotificationCommand} from './notify.js'

test('buildNotificationCommand builds macOS osascript command with safe escaping', () => {
  const cmd = buildNotificationCommand({title: 'snag', body: 'Saved "clip.mp4"', platform: 'darwin'})
  assert.ok(cmd)
  assert.equal(cmd.command, 'osascript')
  assert.equal(cmd.args[0], '-e')
  assert.ok(cmd.args[1]!.includes('display notification "Saved \\"clip.mp4\\"" with title "snag"'))
})

test('buildNotificationCommand builds Linux notify-send command', () => {
  const cmd = buildNotificationCommand({title: 'snag', body: 'Finished 3 items', platform: 'linux'})
  assert.deepEqual(cmd, {command: 'notify-send', args: ['snag', 'Finished 3 items']})
})

test('buildNotificationCommand returns undefined for empty body', () => {
  assert.equal(buildNotificationCommand({title: 'snag', body: '   ', platform: 'darwin'}), undefined)
})
