import assert from 'node:assert/strict'
import {PassThrough} from 'node:stream'
import test from 'node:test'
import {captureFrames, clickTargetAt, findFrameRow, frameRowSpan} from './click-map.js'

test('captureFrames strips ANSI and supports hit-testing and row lookups', () => {
  const stream = captureFrames(new PassThrough() as unknown as NodeJS.WriteStream)
  stream.write('\x1b[32m   yoinks\x1b[0m\n\n  [  yoink  ]\n  ↵ yoink   ^c quit\n')

  assert.equal(findFrameRow('yoinks'), 0)
  assert.deepEqual(frameRowSpan(0), [4, 9])
  assert.equal(frameRowSpan(1), undefined)

  let hit = ''
  const targets = [
    {match: '  yoink  ', padY: 1, action: () => (hit = 'button')},
    {match: '^c quit', action: () => (hit = 'quit')},
  ]

  clickTargetAt(6, 3, targets)?.action()
  assert.equal(hit, 'button')

  hit = ''
  clickTargetAt(6, 2, targets)?.action()
  assert.equal(hit, 'button')

  hit = ''
  clickTargetAt(15, 4, targets)?.action()
  assert.equal(hit, 'quit')

  assert.equal(clickTargetAt(1, 1, targets), undefined)
})
