import {
  lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, writeFile,
} from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join, relative } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linkDir } from '../helpers/link-dir.js'
import { runInit } from '../../src/commands/init.js'
import { linkSkills, type LinkStrategy } from '../../src/skills-link.js'
import { toPosix } from '../../src/safe-write.js'
import { runSync } from '../../src/sync.js'

let root: string
const at = (...p: string[]) => join(root, ...p)
const read = (p: string) => readFile(at(p), 'utf-8')
const exists = (p: string) => lstat(at(p)).then(() => true, () => false)
const put = async (p: string, content: string) => {
  await mkdir(dirname(at(p)), { recursive: true })
  await writeFile(at(p), content)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-link-'))
  await put('src/a/SKILL.md', '# a\n')
  await put('src/a/extra/x.txt', 'x\n')
  await put('src/b/SKILL.md', '# b\n')
  await put('src/_template/SKILL.md', '# t\n')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe.each<LinkStrategy>(['symlink', 'copy'])('linkSkills (%s)', strategy => {
  const link = (dryRun = false) =>
    linkSkills({ projectRoot: root, source: 'src', targets: ['dst'], dryRun, strategy })
  const actions = async () =>
    Object.fromEntries((await link()).map(r => [toPosix(relative(root, r.target)), r.action]))

  it('preserva a skill da pessoa e é idempotente', async () => {
    await put('dst/minha/SKILL.md', 'minha\n')
    expect(await actions()).toEqual({ 'dst/a': 'created', 'dst/b': 'created' })
    expect(await read('dst/a/SKILL.md')).toBe('# a\n')
    expect(await read('dst/a/extra/x.txt')).toBe('x\n')
    expect(await exists('dst/_template')).toBe(false)
    expect(await actions()).toEqual({ 'dst/a': 'unchanged', 'dst/b': 'unchanged' })
    expect(await read('dst/minha/SKILL.md')).toBe('minha\n')
  })

  it('nome igual ao de uma skill da pessoa é conflito', async () => {
    await put('dst/a/SKILL.md', 'minha a\n')
    expect((await actions())['dst/a']).toBe('conflict')
    expect(await read('dst/a/SKILL.md')).toBe('minha a\n')
  })

  it('mantém o link antigo de pasta inteira', async () => {
    await linkDir('src', at('dst'))
    const before = await readlink(at('dst')) // junction guarda o caminho absoluto
    expect(await actions()).toEqual({ dst: 'unchanged' })
    expect(await readlink(at('dst'))).toBe(before)
  })

  it('não toca em link de terceiro nem em link quebrado', async () => {
    for (const to of ['outro', 'nao-existe']) {
      await mkdir(at('outro'), { recursive: true })
      await rm(at('dst'), { force: true })
      await linkDir(to, at('dst'))
      const before = await readlink(at('dst'))
      expect(await actions()).toEqual({ dst: 'conflict' })
      expect(await readlink(at('dst'))).toBe(before)
    }
  })

  it('skill removida da fonte sai do destino; a da pessoa fica', async () => {
    await put('dst/minha/SKILL.md', 'minha\n')
    await link()
    await rm(at('src/b'), { recursive: true })
    expect((await actions())['dst/b']).toBe('removed')
    expect((await readdir(at('dst'))).sort()).toEqual(['a', 'minha'])
  })

  it('dry-run não cria nada; fonte ausente não altera o destino', async () => {
    await link(true)
    expect(await exists('dst')).toBe(false)
    await put('dst/minha/SKILL.md', 'minha\n')
    await rm(at('src'), { recursive: true })
    await expect(link()).rejects.toThrow('não encontrada')
    expect(await read('dst/minha/SKILL.md')).toBe('minha\n')
  })

  it('não cria nada fora do projeto através de uma pasta que é link', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'harness-out-'))
    try {
      await linkDir(outside, at('.tool'))
      const results = await linkSkills({
        projectRoot: root, source: 'src', targets: ['.tool/skills', '../fora'], dryRun: false, strategy,
      })
      expect(results.map(r => [r.action, r.reason])).toEqual([
        ['conflict', 'o caminho leva para fora do projeto'],
        ['conflict', 'o caminho leva para fora do projeto'],
      ])
      expect(await readdir(outside)).toEqual([])
      expect(await exists('../fora')).toBe(false)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('recusa destino sobreposto à fonte', async () => {
    await expect(
      linkSkills({ projectRoot: root, source: 'src', targets: ['src/a'], dryRun: false, strategy }),
    ).rejects.toThrow('sobrepõe')
  })
})

describe('cópias', () => {
  const copy = () =>
    linkSkills({ projectRoot: root, source: 'src', targets: ['dst'], dryRun: false, strategy: 'copy' })

  it('cópia editada ganha backup antes de ser atualizada', async () => {
    await copy()
    await writeFile(at('dst/a/SKILL.md'), 'editada\n')
    await copy()
    expect(await read('dst/a/SKILL.md')).toBe('# a\n')
    const [stamp] = await readdir(at('.harness/.state/backups'))
    expect(await read(`.harness/.state/backups/${stamp}/dst/a/SKILL.md`)).toBe('editada\n')
  })

  it('atualiza a cópia integral antiga (sem manifesto) com backup', async () => {
    await put('dst/index.json', '{}')
    await put('dst/_index.md', '# Skills Registry\n')
    await put('dst/a/SKILL.md', 'velha\n')
    await copy()
    expect(await read('dst/a/SKILL.md')).toBe('# a\n')
    expect((await stat(at('.harness/.state/backups'))).isDirectory()).toBe(true)
  })
})

describe('init + sync com skill própria', () => {
  it('a skill sobrevive e entra no .gitignore só o que o harness criou', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await put('.claude/skills/minha/SKILL.md', 'minha\n')
    await runInit([])
    await runSync({ dryRun: false, forceContext: false })
    await runSync({ dryRun: false, forceContext: false })
    expect(await read('.claude/skills/minha/SKILL.md')).toBe('minha\n')
    expect(await exists('.claude/skills/harness-orchestrator')).toBe(true)
    const ignore = (await read('.gitignore')).split('\n')
    expect(ignore).toContain('.claude/skills/harness-orchestrator')
    expect(ignore).not.toContain('.claude/skills')
    expect(ignore).not.toContain('.claude/skills/minha')
  })
})
