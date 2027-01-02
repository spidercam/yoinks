import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {addHistoryEntry, addToHistory, loadHistory, loadHistoryEntries} from './history.js'

test('loadHistoryEntries reads legacy string[] history files and upgrades on write', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'snag-hist-'))
  t.after(() => fs.rm(dir, {recursive: true, force: true}))
  const file = path.join(dir, 'history.json')

  await fs.writeFile(
    file,
    JSON.stringify(['https://youtu.be/abc', 'https://x.com/user/status/1', 'https://youtu.be/abc']),
  )
  const legacy = loadHistoryEntries(file)
  assert.deepEqual(legacy, [{url: 'https://youtu.be/abc'}, {url: 'https://x.com/user/status/1'}])
  assert.deepEqual(loadHistory(file), ['https://youtu.be/abc', 'https://x.com/user/status/1'])

  const updated = addHistoryEntry(
    {
      url: 'https://youtu.be/abc',
      title: 'Demo Video',
      platform: 'YouTube',
      filepath: '/tmp/demo.mp4',
      downloadedAt: '2027-01-01T00:00:00.000Z',
    },
    file,
  )
  assert.equal(updated.length, 2)
  assert.equal(updated[0]!.title, 'Demo Video')
  assert.equal(updated[0]!.filepath, '/tmp/demo.mp4')

  const urls = addToHistory('https://instagram.com/p/123', {platform: 'Instagram'}, file)
  assert.equal(urls[0], 'https://instagram.com/p/123')
  assert.equal(loadHistoryEntries(file)[0]!.platform, 'Instagram')
})
