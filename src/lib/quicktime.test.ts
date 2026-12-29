import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildVideoEncodeArgs,
  ensureQuickTimeCompatible,
  formatTimestamp,
  inspectStreams,
  isTenBit,
  parseFfmpegStreams,
  parseTimestamp,
  planQuickTimeConversion,
} from './quicktime.js'
import {buildChoices, findFfmpeg} from './ytdlp.js'

test('parseFfmpegStreams parses VP9 + HE-AAC from ffmpeg stderr', () => {
  const stderr = `
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'vid.mp4':
  Duration: 00:00:10.03, start: 0.000000, bitrate: 1598 kb/s
  Stream #0:0[0x1](und): Video: vp9 (Profile 0) (vp09 / 0x39307076), yuv420p(tv, bt709), 1080x1920, 1533 kb/s, 30 fps (default)
  Stream #0:1[0x2](und): Audio: aac (HE-AAC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 58 kb/s (default)
`
  const streams = parseFfmpegStreams(stderr)
  assert.deepEqual(streams, {
    video: {codec: 'vp9', tag: 'vp09', pixFmt: 'yuv420p'},
    audio: {codec: 'aac'},
  })
})

test('parseFfmpegStreams ignores attached pics and parses H.264 + AAC', () => {
  const stderr = `
  Stream #0:0[0x1]: Video: mjpeg (Baseline), yuvj420p(pc), 640x360 [SAR 1:1 DAR 16:9], 90k tbr, 90k tbn (attached pic)
  Stream #0:1[0x2](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1080x1920, 5034 kb/s, 30 fps
  Stream #0:2[0x3](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 125 kb/s
`
  const streams = parseFfmpegStreams(stderr)
  assert.deepEqual(streams, {
    video: {codec: 'h264', tag: 'avc1', pixFmt: 'yuv420p'},
    audio: {codec: 'aac'},
  })
})

test('planQuickTimeConversion skips already QuickTime-compatible MP4s', () => {
  const h264Plan = planQuickTimeConversion('/tmp/video.mp4', {
    video: {codec: 'h264', tag: 'avc1', pixFmt: 'yuv420p'},
    audio: {codec: 'aac'},
  })
  assert.equal(h264Plan.action, 'none')
  assert.equal(h264Plan.targetPath, '/tmp/video.mp4')

  const hevcPlan = planQuickTimeConversion('/tmp/hdr.mp4', {
    video: {codec: 'hevc', tag: 'hvc1', pixFmt: 'yuv420p10le'},
    audio: {codec: 'aac'},
  })
  assert.equal(hevcPlan.action, 'none')
})

test('planQuickTimeConversion remuxes compatible codecs in non-mp4 or wrong HEVC tag', () => {
  const mkvPlan = planQuickTimeConversion('/tmp/clip.mkv', {
    video: {codec: 'h264', pixFmt: 'yuv420p'},
    audio: {codec: 'aac'},
  })
  assert.equal(mkvPlan.action, 'remux')
  assert.equal(mkvPlan.targetPath, '/tmp/clip.mp4')
  assert.ok(mkvPlan.ffmpegArgs.includes('copy'))
  assert.ok(mkvPlan.ffmpegArgs.includes('avc1'))
  assert.ok(mkvPlan.ffmpegArgs.includes('+faststart'))

  const hev1Plan = planQuickTimeConversion('/tmp/clip.mp4', {
    video: {codec: 'hevc', tag: 'hev1', pixFmt: 'yuv420p'},
    audio: {codec: 'aac'},
  })
  assert.equal(hev1Plan.action, 'remux')
  assert.ok(hev1Plan.ffmpegArgs.includes('hvc1'))
})

test('planQuickTimeConversion transcodes VP9, 10-bit H.264, and Opus audio', () => {
  const vp9Plan = planQuickTimeConversion('/tmp/vp9.mp4', {
    video: {codec: 'vp9', tag: 'vp09', pixFmt: 'yuv420p'},
    audio: {codec: 'aac'},
  })
  assert.equal(vp9Plan.action, 'transcode')
  assert.ok(vp9Plan.ffmpegArgs.includes('libx264'))
  assert.ok(vp9Plan.ffmpegArgs.includes('yuv420p'))
  assert.ok(vp9Plan.ffmpegArgs.includes('-c:a'))
  assert.equal(vp9Plan.ffmpegArgs[vp9Plan.ffmpegArgs.indexOf('-c:a') + 1], 'copy')

  const h264TenBitPlan = planQuickTimeConversion('/tmp/10bit.mp4', {
    video: {codec: 'h264', tag: 'avc1', pixFmt: 'yuv420p10le'},
    audio: {codec: 'opus'},
  })
  assert.equal(h264TenBitPlan.action, 'transcode')
  assert.ok(h264TenBitPlan.ffmpegArgs.includes('libx264'))
  assert.equal(h264TenBitPlan.ffmpegArgs[h264TenBitPlan.ffmpegArgs.indexOf('-c:a') + 1], 'aac')

  const audioOnlyTranscode = planQuickTimeConversion('/tmp/opus.webm', {
    video: {codec: 'h264', pixFmt: 'yuv420p'},
    audio: {codec: 'opus'},
  })
  assert.equal(audioOnlyTranscode.action, 'transcode')
  assert.equal(audioOnlyTranscode.targetPath, '/tmp/opus.mp4')
  assert.equal(audioOnlyTranscode.ffmpegArgs[audioOnlyTranscode.ffmpegArgs.indexOf('-c:v') + 1], 'copy')
  assert.equal(audioOnlyTranscode.ffmpegArgs[audioOnlyTranscode.ffmpegArgs.indexOf('-c:a') + 1], 'aac')
})

test('buildChoices prefers avc + mp4a streams and surfaces high-fps and HDR badges', () => {
  const choices = buildChoices({
    title: 'Sample',
    formats: [
      {format_id: '248', ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 1080, fps: 60, dynamic_range: 'HDR10'},
      {
        format_id: '137',
        ext: 'mp4',
        vcodec: 'avc1.640028',
        acodec: 'none',
        height: 1080,
        fps: 60,
        dynamic_range: 'HDR10',
      },
      {format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128},
    ],
  })
  const videoChoice = choices.find(c => c.kind === 'video')
  assert.ok(videoChoice)
  assert.match(videoChoice.label, /1080p60 · HDR · mp4/)
  const formatArg = videoChoice.args[videoChoice.args.indexOf('-f') + 1]
  assert.ok(formatArg?.startsWith('bv*[height=1080][vcodec^=avc]+ba[acodec^=mp4a]/'))
  assert.ok(formatArg?.includes('bv*[height=1080]+ba'))
})

test('parseTimestamp, formatTimestamp, isTenBit, and subtitle preservation work as expected', () => {
  assert.equal(parseTimestamp('45'), 45)
  assert.equal(parseTimestamp('1:30'), 90)
  assert.equal(parseTimestamp('0:01:30.5'), 90.5)
  assert.equal(parseTimestamp('1:75'), undefined)
  assert.equal(parseTimestamp('abc'), undefined)
  assert.equal(formatTimestamp(90), '00:01:30')
  assert.equal(formatTimestamp(3661.5), '01:01:01.5')
  assert.equal(isTenBit('yuv420p10le'), true)
  assert.equal(isTenBit('yuv420p'), false)

  const plan = planQuickTimeConversion(
    '/tmp/subbed.mkv',
    {video: {codec: 'h264', pixFmt: 'yuv420p'}, audio: {codec: 'aac'}, subtitle: true},
    {preserveSubs: true},
  )
  assert.ok(plan.ffmpegArgs.includes('mov_text'))
  assert.ok(plan.ffmpegArgs.includes('-map_chapters'))
})

test('buildVideoEncodeArgs constructs explicit software and hardware args without splicing', () => {
  const hevc10 = {
    codec: 'hevc' as const,
    crf: '28',
    hardwareQuality: '55',
    pixFmt: 'yuv420p10le',
    x265Params: 'log-level=error',
    tag: 'hvc1',
    prefixArgs: ['-map', '0:V:0'],
    suffixArgs: ['-movflags', '+faststart'],
  }
  const sw = buildVideoEncodeArgs(hevc10, 'software')
  const hw = buildVideoEncodeArgs(hevc10, 'hardware')
  assert.ok(sw.includes('libx265') && sw.includes('-x265-params') && sw.includes('yuv420p10le'))
  assert.ok(hw.includes('hevc_videotoolbox') && hw.includes('main10') && hw.includes('p010le'))
  assert.ok(!hw.includes('-x265-params') && !hw.includes('-crf'))
  assert.ok(hw.includes('hvc1') && hw.includes('+faststart'))

  const vp9Plan = planQuickTimeConversion('/tmp/vp9.mp4', {
    video: {codec: 'vp9', pixFmt: 'yuv420p'},
    audio: {codec: 'aac'},
  })
  assert.ok(vp9Plan.hardwareArgs?.includes('h264_videotoolbox'))
  assert.ok(vp9Plan.hardwareArgs?.includes('-vf'))
})

test('ensureQuickTimeCompatible converts a real VP9+Opus webm to H.264+AAC mp4 and removes source', async t => {
  const ffmpeg = await findFfmpeg()
  if (!ffmpeg) {
    t.skip('ffmpeg not available')
    return
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-qt-test-'))
  t.after(() => fs.rm(tmpDir, {recursive: true, force: true}))

  const webmPath = path.join(tmpDir, 'sample.webm')
  const gen = spawnSync(ffmpeg, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=1:size=320x240:rate=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-c:v',
    'libvpx-vp9',
    '-c:a',
    'libopus',
    webmPath,
  ])
  if (gen.status !== 0) {
    t.skip('ffmpeg lacks libvpx-vp9 or libopus for synthetic test')
    return
  }

  let processed = false
  const outPath = await ensureQuickTimeCompatible(webmPath, ffmpeg, {
    onProcessing: () => {
      processed = true
    },
  })

  assert.equal(processed, true)
  assert.equal(outPath, path.join(tmpDir, 'sample.mp4'))
  await assert.rejects(() => fs.stat(webmPath))

  const outStreams = await inspectStreams(ffmpeg, outPath)
  assert.equal(outStreams.video?.codec, 'h264')
  assert.equal(outStreams.video?.tag, 'avc1')
  assert.equal(outStreams.video?.pixFmt, 'yuv420p')
  assert.equal(outStreams.audio?.codec, 'aac')

  // Second pass should be a no-op
  let processedAgain = false
  const secondPath = await ensureQuickTimeCompatible(outPath, ffmpeg, {
    onProcessing: () => {
      processedAgain = true
    },
  })
  assert.equal(secondPath, outPath)
  assert.equal(processedAgain, false)
})

test('rejects an unreadable MP4 without modifying it', async t => {
  const cmd = await findFfmpeg()
  assert.ok(cmd)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-corrupt-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'invalid.mp4')
  await fs.writeFile(file, 'invalid')
  await assert.rejects(ensureQuickTimeCompatible(file, cmd), /No readable video/)
  assert.equal(await fs.readFile(file, 'utf8'), 'invalid')
})
