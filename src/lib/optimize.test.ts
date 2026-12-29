import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {pathToFileURL} from 'node:url'
import {parseArgs} from './args.js'
import {localFile} from './local.js'
import {escapeX265ParamValue, optimize, parseByteSize} from './optimize.js'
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
  for (const flag of [
    '--preset',
    '--preset=fast',
    '--audio',
    '--original',
    '--max-size',
    '--max-size=0MB',
    '--max-size=abc',
  ]) {
    assert.ok(parseArgs(['--optimize', url, flag]).error)
  }
  const hevcArgs = parseArgs(['--hevc', url])
  assert.equal(hevcArgs.hevc, true)
  assert.equal(hevcArgs.optimize, 'balanced')
  assert.equal(hevcArgs.direct, true)
  const maxSizeArgs = parseArgs(['--max-size', '25MB', url])
  assert.equal(maxSizeArgs.maxSize, 25 * 1024 * 1024)
  assert.equal(maxSizeArgs.optimize, 'balanced')
  assert.equal(parseArgs(['--max-size=500KB', url]).maxSize, 500 * 1024)
  assert.equal(parseByteSize('1.5GB'), Math.round(1.5 * 1024 ** 3))
  assert.equal(parseByteSize('0'), undefined)
  assert.equal(parseByteSize('-5MB'), undefined)
})

test('mixed URL and local file arguments do not force optimization on remote URLs', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-mixed-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'clip.mp4')
  await fs.writeFile(file, '')
  const mixed = parseArgs(['https://example.com/video', file])
  assert.equal(mixed.error, undefined)
  assert.deepEqual(mixed.urls, ['https://example.com/video', file])
  assert.equal(mixed.optimize, undefined)
})

test('terminal drops accept quotes, escaped spaces and file URLs', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'my video.mov')
  await fs.writeFile(file, '')
  for (const input of [file, `"${file}"`, `'${file}'`, file.replace(' ', '\\ '), pathToFileURL(file).href]) {
    assert.equal(localFile(`${input} `), file)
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
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=10',
    '-t',
    '1',
    '-c:v',
    'rawvideo',
    source,
  ])
  const original = await fs.readFile(source)
  const run = (file: string) =>
    optimize(file, ffmpeg, 'balanced', {output, height: 180}, new AbortController().signal, () => {})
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

  const hevcResult = await optimize(
    source,
    ffmpeg,
    'balanced',
    {output, height: 180, hevc: true},
    new AbortController().signal,
    () => {},
  )
  const hevcProbe = spawnSync(ffmpeg, ['-hide_banner', '-i', hevcResult.filepath], {encoding: 'utf8'})
  assert.match(hevcProbe.stderr, /Video: hevc.*hvc1.*320x180/)

  const maxTarget = 120 * 1024
  const maxSizeResult = await optimize(
    source,
    ffmpeg,
    'balanced',
    {output, height: 180, maxSize: maxTarget},
    new AbortController().signal,
    () => {},
  )
  assert.ok((await fs.stat(maxSizeResult.filepath)).size <= maxTarget)
  await assert.rejects(
    optimize(source, ffmpeg, 'balanced', {output, height: 180, maxSize: 1024}, new AbortController().signal, () => {}),
    /too small/,
  )

  // Pre-flight short-circuit when source already fits --max-size with no resize/HEVC/trim
  const alreadyFits = await optimize(
    tiny,
    ffmpeg,
    'balanced',
    {output, height: 0, maxSize: 1024 * 1024},
    new AbortController().signal,
    () => {},
  )
  assert.equal(alreadyFits.filepath, tiny)
  assert.match(alreadyFits.summary, /already under/)

  // Trimming support
  const trimmed = await optimize(
    source,
    ffmpeg,
    'balanced',
    {output, height: 180, start: 0, end: 0.5},
    new AbortController().signal,
    () => {},
  )
  assert.match(trimmed.summary, /trimmed/)

  // HEVC 2-pass with colons in output path
  assert.equal(escapeX265ParamValue('a:b\\c'), 'a\\:b\\\\c')
  const colonDir = path.join(output, 'dir:with:colons')
  const hevcMax = await optimize(
    source,
    ffmpeg,
    'balanced',
    {output: colonDir, height: 180, hevc: true, maxSize: maxTarget},
    new AbortController().signal,
    () => {},
  )
  assert.ok((await fs.stat(hevcMax.filepath)).size <= maxTarget)
})
