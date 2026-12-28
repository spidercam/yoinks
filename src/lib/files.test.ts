import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {publish} from './files.js'

test('publish writes to target when free and numbers subsequent collisions', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-publish-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const src1 = path.join(dir, 'src1.mp4')
  const src2 = path.join(dir, 'src2.mp4')
  const src3 = path.join(dir, 'src3.mp4')
  await fs.writeFile(src1, 'one')
  await fs.writeFile(src2, 'two')
  await fs.writeFile(src3, 'three')

  const target = path.join(dir, 'video.mp4')
  assert.equal(await publish(src1, target), target)
  assert.equal(await publish(src2, target), path.join(dir, 'video (2).mp4'))
  assert.equal(await publish(src3, target), path.join(dir, 'video (3).mp4'))
  assert.equal(await fs.readFile(target, 'utf8'), 'one')
  assert.equal(await fs.readFile(path.join(dir, 'video (2).mp4'), 'utf8'), 'two')
  assert.equal(await fs.readFile(path.join(dir, 'video (3).mp4'), 'utf8'), 'three')
})
