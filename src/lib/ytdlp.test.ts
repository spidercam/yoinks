import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  type DownloadProgress,
  download,
  downloadAll,
  downloadYtDlpBinary,
  parseSha256Sums,
  probe,
  resolveReleaseAssetUrl,
  verifyFileSha256,
} from './ytdlp.js'

test('probe stays in memory and temporary metadata is removed on success, failure or abort', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-test-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const ytdlp = path.join(dir, 'fake')
  await fs.writeFile(
    ytdlp,
    [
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
      '  echo audio > "$file"; echo "YOINK_FILE:$file"; exit 0',
      'fi',
      'test "$2" = "--load-info-json" && grep -q sample "$3" && echo "ERROR: metadata found" >&2',
      'exit 1',
    ].join('\n'),
    {mode: 0o700},
  )
  const url = 'https://example.com/video'
  const {infoJson} = await probe(ytdlp, url)
  assert.deepEqual(JSON.parse(infoJson), {title: 'sample'})
  const outDir = path.join(dir, 'downloads')
  for (const signal of [undefined, AbortSignal.abort()]) {
    await assert.rejects(
      download(
        {
          ytdlp,
          url,
          outDir,
          infoJson,
          choice: {kind: 'original', label: 'test', args: []},
        },
        {onProcessing() {}, onProgress() {}},
        signal,
      ),
      signal ? /abort/i : /metadata found/,
    )
    assert.deepEqual(await fs.readdir(outDir), [])
  }
  const controller = new AbortController()
  await assert.rejects(
    download(
      {
        ytdlp,
        url,
        outDir,
        infoJson,
        choice: {kind: 'audio', label: 'test', args: ['--wait']},
      },
      {
        onProcessing() {},
        onProgress() {
          controller.abort()
        },
      },
      controller.signal,
    ),
    /abort|cancel/i,
  )
  assert.equal(controller.signal.aborted, true)
  assert.deepEqual(await fs.readdir(outDir), [])
  const result = await download(
    {
      ytdlp,
      url,
      outDir,
      infoJson,
      choice: {kind: 'audio', label: 'test', args: ['--audio']},
    },
    {onProcessing() {}, onProgress() {}},
  )
  assert.equal(result, path.join(outDir, 'sample.mp3'))
  assert.deepEqual(await fs.readdir(outDir), ['sample.mp3'])
})

test('parseSha256Sums and verifyFileSha256 validate release checksums', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-sha-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'yt-dlp_macos')
  await fs.writeFile(file, 'binary-payload')
  const expected = createHash('sha256').update('binary-payload').digest('hex')
  const sums = [`${'0'.repeat(64)}  yt-dlp_linux`, `${expected}  yt-dlp_macos`].join('\n')

  assert.equal(parseSha256Sums(sums, 'yt-dlp_macos'), expected)
  assert.equal(parseSha256Sums(sums, 'missing'), undefined)
  await verifyFileSha256(file, expected)
  await assert.rejects(verifyFileSha256(file, 'f'.repeat(64)), /Checksum mismatch/)

  assert.equal(
    resolveReleaseAssetUrl(
      'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.01/SHA2-256SUMS',
      'yt-dlp_macos',
    ),
    'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.01/yt-dlp_macos',
  )
  assert.equal(
    resolveReleaseAssetUrl(
      'https://release-assets.githubusercontent.com/github-production-release-asset/123/456?sig=abc',
      'yt-dlp_macos',
    ),
    'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos',
  )
})

test('download parses YOINK_FILE sentinel, flushes unterminated stdout, and resets part per playlist item', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-pl-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const ytdlp = path.join(dir, 'fake-pl')
  await fs.writeFile(
    ytdlp,
    [
      '#!/bin/sh',
      'out=""',
      'while [ "$#" -gt 0 ]; do',
      '  if [ "$1" = "-o" ]; then out=$(dirname "$2"); shift 2; else shift; fi',
      'done',
      'echo "/not/a/real/output/path"',
      'echo "[info] a: Downloading 1 format(s): 137+140"',
      'echo "YOINK|50|100|NA|NA|NA"',
      'echo "YOINK|10|50|NA|NA|NA"',
      'echo audio1 > "$out/01.mp3"',
      'echo "YOINK_FILE:$out/01.mp3"',
      'echo "[info] b: Downloading 1 format(s): 137+140"',
      'echo "YOINK|5|100|NA|NA|NA"',
      'echo audio2 > "$out/02.mp3"',
      'printf "YOINK_FILE:%s" "$out/02.mp3"',
    ].join('\n'),
    {mode: 0o700},
  )
  const outDir = path.join(dir, 'downloads')
  const progress: DownloadProgress[] = []
  const files = await downloadAll(
    {
      ytdlp,
      url: 'https://example.com/playlist',
      outDir,
      playlist: true,
      choice: {kind: 'audio', label: 'audio', args: []},
    },
    {onProcessing() {}, onProgress: p => progress.push(p)},
  )
  assert.deepEqual(files, [path.join(outDir, '01.mp3'), path.join(outDir, '02.mp3')])
  assert.deepEqual(
    progress.map(p => [p.part, p.totalParts]),
    [
      [0, 2],
      [1, 2],
      [0, 2],
    ],
  )
})

test('second playlist publication failure rolls back only new files', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-rollback-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const outDir = path.join(dir, 'downloads')
  await fs.mkdir(outDir)
  const existing = path.join(outDir, '01.mp3')
  await fs.writeFile(existing, 'original')
  const ytdlp = path.join(dir, 'fake')
  await fs.writeFile(
    ytdlp,
    `#!/bin/sh
while [ "$1" != "-o" ]; do shift; done
out=$(dirname "$2")
for file in 01.mp3 02.mp3; do
  echo new > "$out/$file"
  echo "YOINK_FILE:$out/$file"
done`,
    {mode: 0o700},
  )
  const link = fs.link
  t.mock.method(fs, 'link', async (source: string, dest: string) => {
    if (dest === path.join(outDir, '02.mp3')) {
      assert.equal(await fs.readFile(path.join(outDir, '01 (2).mp3'), 'utf8'), 'new\n')
      throw new Error('second publication failed')
    }
    return link(source, dest)
  })
  await assert.rejects(
    downloadAll(
      {
        ytdlp,
        url: 'https://example.com/playlist',
        outDir,
        playlist: true,
        choice: {kind: 'audio', label: 'audio', args: []},
      },
      {onProcessing() {}, onProgress() {}},
    ),
    /second publication failed/,
  )
  assert.deepEqual(await fs.readdir(outDir), ['01.mp3'])
  assert.equal(await fs.readFile(existing, 'utf8'), 'original')
})

test('downloadYtDlpBinary fetches SHA2-256SUMS first and downloads binary from the resolved release URL', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-dl-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const payload = Buffer.from('#!/bin/sh\necho 2026.01.01\n')
  const hash = createHash('sha256').update(payload).digest('hex')
  const asset =
    process.platform === 'win32'
      ? 'yt-dlp.exe'
      : process.platform === 'darwin'
        ? 'yt-dlp_macos'
        : process.arch === 'arm64'
          ? 'yt-dlp_linux_aarch64'
          : 'yt-dlp_linux'
  const requested: string[] = []
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    requested.push(url)
    if (url.endsWith('/SHA2-256SUMS')) {
      const res = new Response(`${hash}  ${asset}\n`, {status: 200})
      Object.defineProperty(res, 'url', {
        value: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.01.01/SHA2-256SUMS',
      })
      return res
    }
    return new Response(payload, {status: 200})
  }) as typeof fetch

  const dest = path.join(dir, 'yt-dlp')
  await downloadYtDlpBinary(dest)
  assert.deepEqual(requested, [
    'https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS',
    `https://github.com/yt-dlp/yt-dlp/releases/download/2026.01.01/${asset}`,
  ])
  assert.deepEqual(await fs.readFile(dest), payload)
})
