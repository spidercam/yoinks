import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {parseArgs} from './args.js'
import {publish} from './files.js'
import {directChoice, preferences} from './options.js'

test('preferences persist only on request and CLI flags override saved settings', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-settings-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'settings.json')
  const read = (...args: string[]) => preferences(parseArgs(args), file)
  assert.equal(read().format, 'mp4')
  read('--save', '--720p', '--original', '--cookies', 'safari', '--output', dir)
  assert.deepEqual(read(), {height: 720, format: 'original', output: dir, cookies: 'safari'})
  assert.equal(read('--cookies', 'chrome').cookies, 'chrome')
  assert.equal(read('--cookies', 'none').cookies, undefined)
  read('--save', '--cookies', 'none')
  assert.deepEqual(read(), {height: 720, format: 'original', output: dir})
  read('--save', '--preset', 'maximum')
  assert.equal(read().preset, 'maximum')
  assert.equal(read('--preset', 'light').preset, 'light')
  read('--save', '--theme', 'dark')
  assert.equal(read().theme, 'dark')
  assert.equal(read('--theme', 'light').theme, 'light')
  assert.equal(directChoice(read('--audio')).kind, 'audio')
  assert.equal(directChoice(read('--best', '--mp4')).kind, 'video')
  assert.match(directChoice(read()).args[1], /720/)
})

test('preferences rejects malformed JSON and non-object shapes cleanly', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-bad-prefs-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'settings.json')
  for (const content of ['{bad json', 'null', '[]', '"string"', '{"output": 123}']) {
    await fs.writeFile(file, content)
    assert.throws(
      () => preferences(parseArgs([]), file),
      new RegExp(`Invalid preferences in ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    )
  }
})

test('concurrent downloads never overwrite existing files', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-files-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const dest = path.join(dir, 'movie.mp4')
  const src = path.join(dir, 'new.mp4')
  await fs.writeFile(dest, 'existing')
  await fs.writeFile(src, 'new')
  const saved = await Promise.all([publish(src, dest), publish(src, dest)])
  assert.equal(new Set(saved).size, 2)
  assert.equal(await fs.readFile(dest, 'utf8'), 'existing')
  for (const file of saved) assert.equal(await fs.readFile(file, 'utf8'), 'new')
})
