import assert from 'node:assert/strict'
import test from 'node:test'
import {isTranscriptFormat, subtitleToPlainText} from './transcript.js'

test('isTranscriptFormat accepts txt, srt, and vtt only', () => {
  assert.equal(isTranscriptFormat('txt'), true)
  assert.equal(isTranscriptFormat('srt'), true)
  assert.equal(isTranscriptFormat('vtt'), true)
  assert.equal(isTranscriptFormat('ass'), false)
})

test('subtitleToPlainText strips VTT metadata, timestamps, inline tags, and rolling duplicates', () => {
  const vtt = [
    'WEBVTT',
    'Kind: captions',
    'Language: en',
    '',
    'NOTE comment block',
    'ignored note line',
    '',
    '00:00:01.000 --> 00:00:03.000 align:start position:0%',
    'Hello <00:00:01.500><c>world</c>',
    '',
    '00:00:03.000 --> 00:00:05.000',
    'Hello world &amp; friends',
    '',
    '00:00:05.000 --> 00:00:07.000',
    'Hello world &amp; friends',
    'Second line &quot;quoted&quot;',
  ].join('\n')

  assert.equal(subtitleToPlainText(vtt), 'Hello world & friends\nSecond line "quoted"\n')
})

test('subtitleToPlainText cleans SRT cue numbers and styling tags', () => {
  const srt = [
    '1',
    '00:00:00,000 --> 00:00:02,000',
    '<i>Welcome</i> {\\an8}to snag',
    '',
    '2',
    '00:00:02,000 --> 00:00:04,000',
    'Second cue',
  ].join('\n')

  assert.equal(subtitleToPlainText(srt), 'Welcome to snag\nSecond cue\n')
})
