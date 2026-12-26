import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isIgnoredByWatch, runSyncWatch } from '../../src/sync-watch.js'

let root: string
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const flags = { dryRun: false, forceContext: false }

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-watch-'))
  await mkdir(join(root, '.harness/core'), { recursive: true })
  await mkdir(join(root, '.harness/commands/generated/claude-code'), { recursive: true })
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('sync --watch', () => {
  it('ignora o que o sync gera', () => {
    for (const f of ['.state/generated.json', 'commands/generated/claude-code/CLAUDE.md',
      'core/context.md', 'skills/_index.md', 'skills/a/SKILL.min.md']) {
      expect(isIgnoredByWatch(f), f).toBe(true)
    }
    expect(isIgnoredByWatch('core/rules.md')).toBe(false)
  })

  it('uma edição gera uma execução, sem laço, e o abort encerra', async () => {
    let runs = 0
    const sync = async () => {
      runs++
      await writeFile(join(root, '.harness/commands/generated/claude-code/CLAUDE.md'), `${runs}`)
      await writeFile(join(root, '.harness/core/context.md'), `${runs}`)
    }
    const stop = new AbortController()
    const done = runSyncWatch(flags, { signal: stop.signal, sync })
    await sleep(700)
    expect(runs).toBe(1)
    await writeFile(join(root, '.harness/core/rules.md'), 'x')
    await sleep(1500)
    expect(runs).toBe(2)
    stop.abort()
    await done
    await writeFile(join(root, '.harness/core/rules.md'), 'y')
    await sleep(600)
    expect(runs).toBe(2)
  }, 15_000)

  it('edição durante um sync roda de novo; erro não derruba o watch', async () => {
    let runs = 0
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const sync = async () => {
      if (++runs === 1) {
        await writeFile(join(root, '.harness/core/rules.md'), 'durante')
        await sleep(800)
        throw new Error('falhou')
      }
    }
    const stop = new AbortController()
    const done = runSyncWatch(flags, { signal: stop.signal, sync })
    await sleep(2000)
    expect(runs).toBe(2)
    stop.abort()
    await done
  }, 15_000)
})
