import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runInit } from '../../src/commands/init.js'
import { diagnose } from '../../src/doctor/index.js'
import { runSync } from '../../src/sync.js'
import { linkDir } from '../helpers/link-dir.js'

let root: string
let outside: string
const at = (...p: string[]) => join(root, ...p)
const put = async (p: string, content: string) => {
  await mkdir(dirname(at(p)), { recursive: true })
  await writeFile(at(p), content)
}
const sync = () => runSync({ dryRun: false, forceContext: false })
const finding = async (id: string) => (await diagnose()).findings.find(f => f.id === id)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-ext-'))
  outside = await mkdtemp(join(tmpdir(), 'harness-shared-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await runInit([])
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

describe('fontes que são links para fora do projeto', () => {
  it('projeto comum não gera aviso', async () => {
    await sync()
    expect(await finding('external-source')).toBeUndefined()
  })

  it('pasta linkada é avisada no sync e no doctor, e continua valendo', async () => {
    await writeFile(join(outside, 'time.md'), '# Regra compartilhada\n')
    await linkDir(outside, at('.harness/core/rules'))
    await sync()

    expect(vi.mocked(console.warn).mock.calls.flat().join('\n')).toContain('.harness/core/rules')
    expect(await readFile(at('CLAUDE.md'), 'utf-8')).toContain('Regra compartilhada')
    const found = await finding('external-source')
    expect(found?.severity).toBe('warning')
    expect(found?.paths).toEqual(['.harness/core/rules'])
  })

  // link de arquivo no Windows exige Modo de Desenvolvedor
  it.skipIf(process.platform === 'win32')('arquivo linkado é avisado', async () => {
    await writeFile(join(outside, 'rules.md'), '# fora\n')
    await rm(at('.harness/core/rules.md'))
    await symlink(join(outside, 'rules.md'), at('.harness/core/rules.md'))
    expect((await finding('external-source'))?.paths).toEqual(['.harness/core/rules.md'])
  })
})

describe('sobras da cópia antiga da pasta de skills', () => {
  it('doctor aponta índice, modelo e skill que saiu da fonte, sem tocar nas suas', async () => {
    await put('.claude/skills/_index.md', '# Skills Registry\n')
    await put('.claude/skills/index.json', JSON.stringify({ skills: [{ name: 'antiga' }] }))
    await put('.claude/skills/_template/SKILL.md', 'modelo\n')
    await put('.claude/skills/antiga/SKILL.md', 'velha\n')
    await put('.claude/skills/minha/SKILL.md', 'minha\n')
    await sync()

    const paths = (await finding('legacy-leftover'))?.paths
    expect(paths).toEqual([
      '.claude/skills/_index.md',
      '.claude/skills/_template',
      '.claude/skills/antiga',
      '.claude/skills/index.json',
    ])
  })

  it('com skills.source próprio, a skill que está na fonte não é sobra', async () => {
    const path = at('.harness/harness.config.json')
    const config = JSON.parse(await readFile(path, 'utf-8'))
    config.skills = { ...config.skills, source: 'docs/skills' }
    await writeFile(path, JSON.stringify(config))
    await put('docs/skills/atual/SKILL.md', 'atual\n')
    await put('.claude/skills/_index.md', '# Skills Registry\n')
    await put('.claude/skills/index.json', JSON.stringify({ skills: [{ name: 'atual' }, { name: 'antiga' }] }))
    await put('.claude/skills/antiga/SKILL.md', 'velha\n')
    await put('.claude/skills/atual/SKILL.md', 'atual\n')
    // sem sync: é o estado em que o doctor encontra quem acabou de atualizar

    const paths = (await finding('legacy-leftover'))?.paths
    expect(paths).toContain('.claude/skills/antiga')
    expect(paths).not.toContain('.claude/skills/atual')
  })

  // a própria fonte numa das pastas padrão (ou alcançada por link) não é cópia
  it.each([
    ['numa pasta padrão', '.claude/skills', null],
    ['alcançada por link', 'shared/skills', 'shared'],
  ])('skills.source %s não é acusada de sobra', async (_, source, linked) => {
    const path = at('.harness/harness.config.json')
    const config = JSON.parse(await readFile(path, 'utf-8'))
    config.skills = { source, targets: ['.agents/skills'] }
    await writeFile(path, JSON.stringify(config))
    await put(`${source}/_index.md`, '# Skills Registry\n')
    await put(`${source}/index.json`, JSON.stringify({ skills: [] }))
    await put(`${source}/_template/SKILL.md`, 'modelo\n')
    if (linked) {
      await rm(at('.claude'), { recursive: true, force: true })
      await linkDir(at(linked), at('.claude'))
    }

    expect((await finding('legacy-leftover'))?.paths ?? []).toEqual([])
  })

  it('pasta só com skills suas não é sobra', async () => {
    await put('.claude/skills/minha/SKILL.md', 'minha\n')
    await put('.claude/skills/_template/SKILL.md', 'meu modelo\n')
    await sync()
    expect(await finding('legacy-leftover')).toBeUndefined()
  })
})
