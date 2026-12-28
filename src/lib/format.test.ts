import assert from 'node:assert/strict'
import test from 'node:test'
import {formatBytes, formatDuration, formatEta, formatSpeed, shortenPath, truncate, wrapText} from './format.js'

test('formatBytes formats byte sizes cleanly', () => {
  assert.equal(formatBytes(0), '')
  assert.equal(formatBytes(-5), '')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(12 * 1024 ** 2), '12 MB')
  assert.equal(formatBytes(2.5 * 1024 ** 3), '2.5 GB')
})

test('formatDuration, formatSpeed, and formatEta handle edge values', () => {
  assert.equal(formatDuration(0), '')
  assert.equal(formatDuration(65), '1:05')
  assert.equal(formatDuration(3661), '1:01:01')
  assert.equal(formatSpeed(0), '')
  assert.equal(formatSpeed(2 * 1024 ** 2), '2.0 MB/s')
  assert.equal(formatEta(0), '')
  assert.equal(formatEta(90), '1:30')
})

test('truncate, shortenPath, and wrapText keep text within bounds', () => {
  assert.equal(truncate('hello', 10), 'hello')
  assert.equal(truncate('hello world', 6), 'hello…')
  assert.equal(shortenPath('/Users/alice/Downloads/clip.mp4', '/Users/alice', 60), '~/Downloads/clip.mp4')
  const short = shortenPath('/Users/alice/Downloads/a-very-long-video-filename-here.mp4', '/Users/alice', 24)
  assert.ok(short.length <= 24)
  assert.ok(short.endsWith('….mp4'))
  assert.deepEqual(wrapText('one two three four', 10), ['one two', 'three four'])
})
