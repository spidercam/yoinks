import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {createHash} from 'node:crypto'
import {download, parseSha256Sums, probe, verifyFileSha256} from './ytdlp.js'

test('probe stays in memory and temporary metadata is removed on success, failure or abort', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-test-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const ytdlp = path.join(dir, 'fake')
  await fs.writeFile(ytdlp, [
    '#!/bin/sh',
    'if [ "$2" = "-J" ]; then echo \'{"title":"sample"}\'; exit; fi',
    'if [ "$4" = "--wait" ]; then',
    '  grep -q sample "$3" || exit 1',
    '  echo "YOINK|1|2|NA|NA|NA"',
    '  exec sleep 10',
    'fi',
    'if [ "$4" = "--audio" ]; then',
    '  file="$(dirname "$3")/sample.mp3"',
    '  grep -q sample "$3" || exit 1',
    '  echo audio > "$file"; echo "$file"; exit 0',
    'fi',
    'test "$2" = "--load-info-json" && grep -q sample "$3" && echo "ERROR: metadata found" >&2',
    'exit 1',
  ].join('\n'), {mode: 0o700})
  const url = 'https://example.com/video'
  const {infoJson} = await probe(ytdlp, url)
  assert.deepEqual(JSON.parse(infoJson), {title: 'sample'})
  const outDir = path.join(dir, 'downloads')
  for (const signal of [undefined, AbortSignal.abort()]) {
    await assert.rejects(download({
      ytdlp, url, outDir, infoJson, choice: {kind: 'original', label: 'test', args: []},
    }, {onProcessing() {}, onProgress() {}}, signal), signal ? /abort/i : /metadata found/)
    assert.deepEqual(await fs.readdir(outDir), [])
  }
  const controller = new AbortController()
  await assert.rejects(download({
    ytdlp, url, outDir, infoJson, choice: {kind: 'audio', label: 'test', args: ['--wait']},
  }, {onProcessing() {}, onProgress() {controller.abort()}}, controller.signal), /abort|cancel/i)
  assert.equal(controller.signal.aborted, true)
  assert.deepEqual(await fs.readdir(outDir), [])
  const result = await download({
    ytdlp, url, outDir, infoJson, choice: {kind: 'audio', label: 'test', args: ['--audio']},
  }, {onProcessing() {}, onProgress() {}})
  assert.equal(result, path.join(outDir, 'sample.mp3'))
  assert.deepEqual(await fs.readdir(outDir), ['sample.mp3'])
})

test('parseSha256Sums and verifyFileSha256 validate release checksums', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-sha-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'yt-dlp_macos')
  await fs.writeFile(file, 'binary-payload')
  const expected = createHash('sha256').update('binary-payload').digest('hex')
  const sums = [
    `${'0'.repeat(64)}  yt-dlp_linux`,
    `${expected}  yt-dlp_macos`,
  ].join('\n')

  assert.equal(parseSha256Sums(sums, 'yt-dlp_macos'), expected)
  assert.equal(parseSha256Sums(sums, 'missing'), undefined)
  await verifyFileSha256(file, expected)
  await assert.rejects(verifyFileSha256(file, 'f'.repeat(64)), /Checksum mismatch/)
})
