import assert from 'node:assert/strict'
import {execFileSync, spawn, spawnSync} from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test, {describe, type TestContext} from 'node:test'
import {findFfmpeg} from './ytdlp.js'

async function sandbox(t: TestContext) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'yoinks-cli-'))
  t.after(() => fs.rm(home, {recursive: true, force: true}))
  const output = path.join(home, 'my downloads')
  const cli = path.resolve('dist/cli.js')
  const run = (args: string[], input = '') =>
    new Promise<{status: number | null; stdout: string; stderr: string}>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, ...args], {
        cwd: home,
        env: {...process.env, HOME: home},
        timeout: 30_000,
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk
      })
      child.stderr.setEncoding('utf8').on('data', chunk => {
        stderr += chunk
      })
      child.once('error', reject)
      child.once('close', status => resolve({status, stdout, stderr}))
      child.stdin.end(input)
    })
  return {home, output, run}
}

describe('CLI integration', {concurrency: true}, () => {
  test('CLI rejects oversized encodes without publishing a path or touching existing files', async t => {
    const ffmpeg = await findFfmpeg()
    if (!ffmpeg) return t.skip('requires FFmpeg')
    const {home, output, run} = await sandbox(t)
    const source = path.join(home, 'short clip.avi')
    // The bitrate passes the initial check, but the encoded clip exceeds 5 KB even at the bitrate floor.
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30',
      '-frames:v',
      '30',
      '-c:v',
      'rawvideo',
      source,
    ])
    const original = await fs.readFile(source)
    await fs.mkdir(output)
    const existing = path.join(output, 'short clip.optimized.mp4')
    await fs.writeFile(existing, 'keep')
    const result = await run(['--max-size', '5KB', '--output', output, source])
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /exceeds --max-size .* > 5120 bytes/)
    assert.equal(result.stdout, '')
    assert.deepEqual(await fs.readdir(output), [path.basename(existing)])
    assert.equal(await fs.readFile(existing, 'utf8'), 'keep')
    assert.deepEqual(await fs.readFile(source), original)
  })

  test('CLI reads saved settings and continues a piped batch after a failed input', async t => {
    const ffmpeg = await findFfmpeg()
    if (!ffmpeg) return t.skip('requires FFmpeg')
    const {home, output, run} = await sandbox(t)
    const source = path.join(home, 'my clip.avi')
    execFileSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=10',
      '-t',
      '1',
      '-c:v',
      'rawvideo',
      source,
    ])
    const saved = await run(['--save', '--output', output, '--preset', 'light'])
    assert.equal(saved.status, 0, saved.stderr)
    const result = await run(['--max-size=80KB'], `missing.avi\n${source}\n`)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /missing\.avi/)
    assert.match(result.stderr, /\[2\/2\] light/)
    const file = path.join(output, 'my clip.optimized.mp4')
    assert.equal(result.stdout.trim(), file)
    assert.ok((await fs.stat(file)).size <= 80 * 1024)
    execFileSync(ffmpeg, ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-'])
    assert.deepEqual(await fs.readdir(output), [path.basename(file)])
  })

  test('packaged --update runs the installer and then updates yt-dlp offline', async t => {
    const {home} = await sandbox(t)
    const bin = path.join(home, 'bin')
    const installed = path.join(home, 'node_modules', 'yoinks')
    await fs.mkdir(bin)
    await fs.mkdir(installed, {recursive: true})
    execFileSync('pnpm', ['pack', '--pack-destination', home])
    const archive = (await fs.readdir(home)).find(name => name.endsWith('.tgz'))
    assert.ok(archive)
    execFileSync('tar', ['-xzf', path.join(home, archive), '-C', installed, '--strip-components=1'])
    await fs.symlink(path.resolve('node_modules'), path.join(installed, 'node_modules'), 'dir')

    // Only expose the installer utilities and local stand-ins to the child process.
    for (const tool of ['sh', 'mktemp', 'rm', 'tar', 'gzip', 'which']) {
      await fs.symlink(execFileSync('which', [tool], {encoding: 'utf8'}).trim(), path.join(bin, tool))
    }
    const stub = (name: string, script: string) =>
      fs.writeFile(path.join(bin, name), `#!/bin/sh\nset -eu\n${script}`, {mode: 0o755})
    await stub('curl', 'tar -czf source.tar.gz -C "$HOME" node_modules/yoinks/package.json')
    await stub(
      'pnpm',
      `
    echo "pnpm $*" >> "$HOME/steps"
    case "$1" in
      pack)
        shift
        dest="."
        if [ "\${1:-}" = "--pack-destination" ]; then dest="$2"; fi
        echo packed > "$dest/yoinks.tgz"
        ;;
      bin) echo "$HOME/bin" ;;
    esac
  `,
    )
    await stub('npm', 'echo "npm $*" >> "$HOME/steps"')
    await stub('yoinks', 'echo "yoinks $*" >> "$HOME/steps"')
    await stub('yt-dlp', 'echo "yt-dlp $*" >> "$HOME/steps"')
    const result = spawnSync(process.execPath, [path.join(installed, 'dist/cli.js'), '--update'], {
      env: {...process.env, HOME: home, PATH: bin},
      cwd: home,
      encoding: 'utf8',
      timeout: 15_000,
    })
    assert.equal(result.status, 0, result.stderr)
    const steps = (await fs.readFile(path.join(home, 'steps'), 'utf8')).trim().split('\n')
    assert.deepEqual(steps.slice(0, 2), ['pnpm install --frozen-lockfile', 'pnpm run build'])
    assert.match(steps[2]!, /^pnpm pack --pack-destination /)
    const realHome = await fs.realpath(home)
    assert.match(
      steps[3]!,
      new RegExp(`^npm install -g --prefix ${realHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} .*/yoinks\\.tgz$`),
    )
    assert.deepEqual(steps.slice(4), ['yoinks --version', 'yt-dlp --version', 'yt-dlp -U'])
  })

  test('interactive CLI opens presets for a local file, backs out and restores the terminal', async t => {
    const {home} = await sandbox(t)
    const source = path.join(home, 'clip.mov')
    await fs.writeFile(source, '')
    // Give the child terminal capabilities while keeping its input and output on pipes.
    const terminal = path.join(home, 'terminal.mjs')
    await fs.writeFile(
      terminal,
      `
    Object.assign(process.stdin, {isTTY: true, setRawMode() { return this }})
    Object.assign(process.stdout, {isTTY: true, columns: 100, rows: 36})
  `,
    )
    const child = spawn(process.execPath, ['--import', terminal, path.resolve('dist/cli.js'), source], {
      cwd: home,
      env: {...process.env, HOME: home, CI: 'false', TERM: 'xterm'},
      timeout: 10_000,
    })
    t.after(() => {
      if (child.exitCode === null) child.kill('SIGKILL')
    })
    let screen = ''
    let errors = ''
    let back = false
    // OpenTUI's differential cell renderer skips unchanged space cells between
    // words on screen transitions, so match tokens rather than contiguous spaces.
    const hasInputScreen = (raw: string) => raw.includes('Paste') && raw.includes('video') && raw.includes('yoink')
    child.stderr.on('data', chunk => {
      errors += chunk
    })
    child.stdout.setEncoding('utf8').on('data', chunk => {
      screen += chunk
      if (!back && screen.includes('Balanced')) {
        back = true
        child.stdin.write('\x1b')
      } else if (back && hasInputScreen(screen) && !child.stdin.writableEnded) {
        child.stdin.end('\x03')
      }
    })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    assert.equal(code, 0, errors || screen.slice(-500))
    assert.match(screen, /Balanced/)
    assert.ok(hasInputScreen(screen))
    assert.ok(screen.includes('\x1b[?1049l'))
  })
})
