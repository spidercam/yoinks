import assert from 'node:assert/strict'
import test from 'node:test'
import {detectPlatform, isProbablyUrl} from './platforms.js'

test('detectPlatform identifies known hosts and subdomains', () => {
  assert.deepEqual(detectPlatform('https://youtu.be/dQw4w9WgXcQ'), {key: 'youtube', label: 'YouTube'})
  assert.deepEqual(detectPlatform('https://mobile.twitter.com/user/status/1'), {key: 'x', label: 'X / Twitter'})
  assert.deepEqual(detectPlatform('https://www.instagram.com/reel/abc/'), {key: 'instagram', label: 'Instagram'})
  assert.deepEqual(detectPlatform('https://www.threads.com/@user/post/1'), {key: 'threads', label: 'Threads'})
  assert.deepEqual(detectPlatform('https://vimeo.com/123456'), {key: 'vimeo', label: 'Vimeo'})
  assert.deepEqual(detectPlatform('https://example.org/video.mp4'), {key: 'generic', label: 'example.org'})
  assert.deepEqual(detectPlatform('not a url'), {key: 'unknown', label: 'Unknown site'})
})

test('isProbablyUrl accepts only http and https URLs', () => {
  assert.equal(isProbablyUrl('https://example.com/v'), true)
  assert.equal(isProbablyUrl('http://localhost:8080/v'), true)
  assert.equal(isProbablyUrl('file:///tmp/video.mp4'), false)
  assert.equal(isProbablyUrl('ftp://example.com/v'), false)
  assert.equal(isProbablyUrl('/Users/me/video.mp4'), false)
})
