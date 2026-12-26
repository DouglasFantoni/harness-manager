import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runSkillAdd, runSkillSync } from '../../src/commands/skill-sync.js'
import { extractMeta, findMetaFence, injectLocalMeta } from '../../src/remote-meta.js'

const REMOTE = '---\nname: x\n---\n\n# Skill: X\n\nCusto $& e $1.\n\n```yaml\nexemplo: 1\n```\n'
const local = { source: 'https://r.test/x/SKILL.md', synced_at: '2026-01-01', sync: true }

describe('remote-meta', () => {
  it('cria o Meta após o título sem tocar em exemplos yaml', () => {
    expect(findMetaFence(REMOTE)).toBeNull()
    const out = injectLocalMeta(REMOTE, local)
    expect(out.indexOf('## Meta')).toBeGreaterThan(out.indexOf('# Skill: X'))
    expect(out.startsWith('---\nname: x\n---\n')).toBe(true)
    expect(out).toContain('Custo $& e $1.')
    expect(out).toContain('```yaml\nexemplo: 1\n```')
    expect(extractMeta(out).source).toBe(local.source)
    expect(injectLocalMeta(out, local)).toBe(out)
  })
})

describe('skill remota sem versão e falhas', () => {
  let root: string
  const out: string[] = []
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harness-remote-'))
    await mkdir(join(root, '.harness/skills'), { recursive: true })
    await writeFile(join(root, '.harness/harness.config.json'), '{}')
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    out.length = 0
    vi.spyOn(console, 'log').mockImplementation((...a) => { out.push(a.join(' ')) })
    vi.stubGlobal('fetch', async () => new Response(REMOTE))
  })
  afterEach(async () => {
    process.exitCode = 0
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  it('instala com source e não regrava o que não mudou', async () => {
    await runSkillAdd(['https://r.test/x/SKILL.md'])
    const path = join(root, '.harness/skills/x/SKILL.md')
    const installed = await readFile(path, 'utf-8')
    expect(installed).toContain('source: "https://r.test/x/SKILL.md"')
    await runSkillSync([])
    expect(await readFile(path, 'utf-8')).toBe(installed)
    expect(process.exitCode || 0).toBe(0)
  })

  it('falha de busca não vira "todas atualizadas"', async () => {
    await runSkillAdd(['https://r.test/x/SKILL.md'])
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }))
    for (const args of [['--check'], [], ['--check', 'nao-existe']]) {
      out.length = 0
      process.exitCode = 0
      await runSkillSync(args)
      expect(out.join('\n'), args.join(' ')).toContain('não puderam ser verificadas')
      expect(out.join('\n')).not.toContain('estão atualizadas')
      expect(process.exitCode).toBe(1)
    }
  })
})
