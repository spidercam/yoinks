import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {pathToFileURL} from 'node:url'
import {parseArgs} from './args.js'
import {localFile} from './local.js'
import {optimize} from './optimize.js'
import {findFfmpeg} from './ytdlp.js'

test('optimization accepts paths as single arguments and validates presets and formats', () => {
  const file = 'a video.mov'
  const url = 'https://example.com/movie'
  const args = parseArgs(['--optimize', file, url, '--720p'])
  assert.deepEqual(args.urls, [file, url])
  assert.equal(args.optimize, 'balanced')
  assert.equal(args.height, 720)
  assert.equal(parseArgs(['--preset', 'light', '--optimize', url]).optimize, 'light')
  assert.equal(parseArgs(['--preset=maximum', url]).direct, true)
  for (const flag of ['--preset', '--preset=fast', '--audio', '--original']) {
    assert.ok(parseArgs(['--optimize', url, flag]).error)
  }
})

test('terminal drops accept quotes, escaped spaces and file URLs', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'my video.mov')
  await fs.writeFile(file, '')
  for (const input of [file, '"' + file + '"', "'" + file + "'", file.replace(' ', '\\ '), pathToFileURL(file).href]) {
    assert.equal(localFile(input + ' '), file)
  }
  assert.equal(parseArgs([file]).initialUrl, file)
  assert.equal(localFile(dir), undefined)
})

test('compression caps height, preserves existing files and cleans up after failure', async t => {
  const ffmpeg = await findFfmpeg()
  if (!ffmpeg) return t.skip('requires FFmpeg')
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-'))
  t.after(() => fs.rm(output, {recursive: true, force: true}))
  const source = path.join(output, 'my video.avi')
  const existing = path.join(output, 'my video.optimized.mp4')
  await fs.writeFile(existing, 'keep')
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=10',
    '-t', '1', '-c:v', 'rawvideo', source])
  const original = await fs.readFile(source)
  const run = (file: string) => optimize(file, ffmpeg, 'balanced', {output, height: 180},
    new AbortController().signal, () => {})
  const result = await run(source)
  assert.equal(result.filepath, path.join(output, 'my video.optimized (2).mp4'))
  assert.match(result.summary, /% saved/)
  assert.ok((await fs.stat(result.filepath)).size < original.length)
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', result.filepath], {encoding: 'utf8'})
  assert.match(probe.stderr, /Video: h264.*320x180/)
  await assert.rejects(run(existing), /video stream/)
  assert.deepEqual(await fs.readFile(source), original)
  assert.equal(await fs.readFile(existing, 'utf8'), 'keep')
  const tiny = path.join(output, 'tiny.gif')
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=32x32', '-frames:v', '2', tiny])
  const skipped = await run(tiny)
  assert.equal(skipped.filepath, tiny)
  assert.match(skipped.summary, /kept original only/)
  assert.equal((await fs.readdir(output)).length, 4)
})
