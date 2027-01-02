import assert from 'node:assert/strict'
import test from 'node:test'
import {generateCompletions, isCompletionShell} from './completions.js'

test('isCompletionShell validates supported shells', () => {
  assert.equal(isCompletionShell('zsh'), true)
  assert.equal(isCompletionShell('bash'), true)
  assert.equal(isCompletionShell('fish'), true)
  assert.equal(isCompletionShell('pwsh'), false)
})

test('generateCompletions outputs valid scripts containing key flags for zsh, bash, and fish', () => {
  const zsh = generateCompletions('zsh')
  assert.ok(zsh.startsWith('#compdef snag'))
  assert.ok(zsh.includes('--transcript'))
  assert.ok(zsh.includes('--proxy'))
  assert.ok(zsh.includes('--archive'))

  const bash = generateCompletions('bash')
  assert.ok(bash.includes('complete -F _snag_completions snag'))
  assert.ok(bash.includes('--split-chapters'))
  assert.ok(bash.includes('--gif-fps'))

  const fish = generateCompletions('fish')
  assert.ok(fish.includes('complete -c snag -l transcript'))
  assert.ok(fish.includes('complete -c snag -l notify'))
})
