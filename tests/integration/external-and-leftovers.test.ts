import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'fs/promises'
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

  it('link para fora dentro de pasta alcançada por link interno é avisado', async () => {
    await mkdir(at('docs/rules'), { recursive: true })
    await linkDir(outside, at('docs/rules/time'))
    await writeFile(join(outside, 'time.md'), '# fora\n')
    await linkDir(at('docs/rules'), at('.harness/core/rules'))
    expect((await finding('external-source'))?.paths).toEqual(['.harness/core/rules/time'])
  })

  it('links internos em laço ou para a raiz do projeto não travam nem geram aviso', async () => {
    await mkdir(at('docs/rules'), { recursive: true })
    await mkdir(at('node_modules'), { recursive: true })
    await linkDir(outside, at('node_modules/dep'))
    await linkDir(at('docs/rules'), at('docs/rules/self'))
    await linkDir(root, at('docs/rules/root'))
    await linkDir(at('docs/rules'), at('.harness/core/rules'))
    expect(await finding('external-source')).toBeUndefined()
  })

  // chmod não restringe leitura no Windows nem para o root
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'pasta sem permissão atrás de link interno não derruba o sync',
    async () => {
      await mkdir(at('docs/rules/data'), { recursive: true })
      await linkDir(at('docs/rules'), at('.harness/core/rules'))
      await chmod(at('docs/rules/data'), 0o000)
      try {
        await sync()
        expect(await finding('sync-fails')).toBeUndefined()
        expect(await finding('check-failed')).toBeUndefined()
      } finally {
        await chmod(at('docs/rules/data'), 0o755)
      }
    },
  )

  it.skipIf(process.platform === 'win32')('project-details.json linkado para fora é avisado', async () => {
    const path = at('.harness/project-details.json')
    await writeFile(join(outside, 'details.json'), await readFile(path, 'utf-8'))
    await rm(path)
    await symlink(join(outside, 'details.json'), path)
    expect((await finding('external-source'))?.paths).toEqual(['.harness/project-details.json'])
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

  const configure = async (change: (config: any) => void) => {
    const path = at('.harness/harness.config.json')
    const config = JSON.parse(await readFile(path, 'utf-8'))
    change(config)
    await writeFile(path, JSON.stringify(config))
  }

  it('fonte dentro de uma pasta padrão não esconde a cópia antiga ao redor dela', async () => {
    await configure(c => { c.skills = { source: '.claude/skills/team', targets: ['.agents/skills'] } })
    await put('.claude/skills/team/atual/SKILL.md', 'atual\n')
    await put('.claude/skills/team/_index.md', '# Skills Registry\n')
    await put('.claude/skills/_index.md', '# Skills Registry\n')
    await put('.claude/skills/index.json', JSON.stringify({ skills: [{ name: 'team' }, { name: 'antiga' }] }))
    await put('.claude/skills/antiga/SKILL.md', 'velha\n')

    expect((await finding('legacy-leftover'))?.paths).toEqual([
      '.claude/skills/_index.md',
      '.claude/skills/antiga',
      '.claude/skills/index.json',
    ])
  })

  it.each(['.cursor/skills/_harness', '.github/harness'])(
    'skills.source na pasta do espelho inativo %s não é sobra',
    async source => {
      await configure(c => {
        c.skills = { source, targets: ['.claude/skills'] }
        for (const tool of ['cursor', 'copilot']) c.tools[tool] = { ...c.tools[tool], enabled: false }
      })
      await put(`${source}/atual/SKILL.md`, 'atual\n')
      expect((await finding('legacy-leftover'))?.paths ?? []).toEqual([])
    },
  )

  it('fonte dentro do espelho inativo: acusa só o que está ao lado dela', async () => {
    await configure(c => {
      c.skills = { source: '.cursor/skills/_harness/team', targets: ['.claude/skills'] }
      c.tools.cursor = { ...c.tools.cursor, enabled: false }
    })
    await put('.cursor/skills/_harness/team/atual/SKILL.md', 'atual\n')
    await put('.cursor/skills/_harness/velha/SKILL.md', 'velha\n')
    expect((await finding('legacy-leftover'))?.paths).toEqual(['.cursor/skills/_harness/velha'])
  })

  it('link em laço ao lado da fonte no espelho não derruba a checagem', async () => {
    await configure(c => {
      c.skills = { source: '.cursor/skills/_harness/team', targets: ['.claude/skills'] }
      c.tools.cursor = { ...c.tools.cursor, enabled: false }
    })
    await put('.cursor/skills/_harness/team/atual/SKILL.md', 'atual\n')
    await put('.cursor/skills/_harness/velha/SKILL.md', 'velha\n')
    await linkDir(at('.cursor/skills/_harness/loop'), at('.cursor/skills/_harness/loop'))

    expect(await finding('check-failed')).toBeUndefined()
    expect((await finding('legacy-leftover'))?.paths).toEqual(['.cursor/skills/_harness/velha'])
  })

  it('o que foi gerado e hoje está na skills.source não é órfão', async () => {
    await sync()
    await configure(c => {
      delete c.skills
      c.tools.cursor = { ...c.tools.cursor, enabled: true }
    })
    await sync()
    await configure(c => {
      c.skills = { source: '.cursor/skills/_harness/skills', targets: ['.claude/skills'] }
      c.tools.cursor = { ...c.tools.cursor, enabled: false }
    })
    const orphans = (await finding('orphan-generated'))?.paths ?? []
    expect(orphans.filter(p => p.startsWith('.cursor/skills/_harness/skills/'))).toEqual([])
  })

  it('pasta só com skills suas não é sobra', async () => {
    await put('.claude/skills/minha/SKILL.md', 'minha\n')
    await put('.claude/skills/_template/SKILL.md', 'meu modelo\n')
    await sync()
    expect(await finding('legacy-leftover')).toBeUndefined()
  })
})
