import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {pathToFileURL} from 'node:url'
import {isMediaFile, localFile} from './local.js'

test('isMediaFile recognizes common video extensions case-insensitively', () => {
  for (const name of ['clip.mp4', 'movie.MOV', 'demo.mkv', 'anim.gif', 'raw.webm', 'vid.avi']) {
    assert.equal(isMediaFile(name), true)
  }
  for (const name of ['notes.txt', 'photo.png', 'archive.zip', 'no-extension']) {
    assert.equal(isMediaFile(name), false)
  }
})

test('localFile resolves media files and rejects non-media files by default', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-local-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const video = path.join(dir, 'sample clip.mp4')
  const note = path.join(dir, 'notes.txt')
  await fs.writeFile(video, '')
  await fs.writeFile(note, 'hello')

  assert.equal(localFile(video), video)
  assert.equal(localFile(`"${video}"`), video)
  assert.equal(localFile(video.replace(' ', '\\ ')), video)
  assert.equal(localFile(pathToFileURL(video).href), video)
  assert.equal(localFile(note), undefined)
  assert.equal(localFile(note, {anyFile: true}), note)
  assert.equal(localFile(dir), undefined)
  assert.equal(localFile('   '), undefined)
})
