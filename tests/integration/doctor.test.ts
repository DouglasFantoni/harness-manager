import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linkDir } from '../helpers/link-dir.js'
import { formatDoctorReport, runDoctor } from '../../src/commands/doctor.js'
import { diagnose } from '../../src/doctor/index.js'
import { runSync } from '../../src/sync.js'

const SCAFFOLD = join(dirname(fileURLToPath(import.meta.url)), '../../scaffold')

let root: string
let log: ReturnType<typeof vi.spyOn>
const at = (...p: string[]) => join(root, ...p)
const read = (p: string) => readFile(at(p), 'utf-8')
const put = async (p: string, content: string) => {
  await mkdir(dirname(at(p)), { recursive: true })
  await writeFile(at(p), content)
}
const editJson = async (p: string, mutate: (v: any) => void) => {
  const value = JSON.parse(await read(p))
  mutate(value)
  await put(p, JSON.stringify(value, null, 2))
}
const configure = (mutate: (c: any) => void) => editJson('.harness/harness.config.json', mutate)
const sync = () => runSync({ dryRun: false, forceContext: false })
const find = async (id: string) => (await diagnose()).findings.find(f => f.id === id)

/** Caminho, conteúdo (ou alvo do link) e mtime de tudo no projeto. */
async function snapshot(): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(e.parentPath, e.name)
    const { mtimeMs } = await lstat(path)
    const body = e.isSymbolicLink() ? await readlink(path) : e.isFile() ? await readFile(path, 'utf-8') : ''
    out.push(`${path}|${mtimeMs}|${body}`)
  }
  return out.sort()
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-doctor-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  log = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await cp(SCAFFOLD, at('.harness'), { recursive: true })
  // projeto completo: nada a apontar depois do sync
  await put('.harness/project-details.json', JSON.stringify({
    project: { name: 'demo', description: 'demo', type: 'single', stack: { backend: [], frontend: [], infra: [] } },
    structure: { root: '.', apps: [], packages: [], shared: [] },
    commands: {
      lint: 'l', test: 't', typecheck: 'tc', build: 'b', dev: 'd', custom: { testCoverage: 'c' },
    },
    conventions: { branch_pattern: 'x', commit_pattern: 'y', pr_template: 'z' },
    context_hints: { entry_points: [], avoid_paths: [], critical_files: [] },
  }))
})
afterEach(async () => {
  vi.restoreAllMocks()
  process.exitCode = undefined
  await rm(root, { recursive: true, force: true })
})

describe('harness doctor', () => {
  it('instalação em dia não tem erro nem aviso', async () => {
    await sync()
    const report = await diagnose()
    expect(report.findings.filter(f => f.severity !== 'info')).toEqual([])
    expect(report.ok).toBe(true)
    expect(formatDoctorReport(report)).toContain('✅ Nenhum problema encontrado')
  })

  it('não grava nada, antes ou depois do sync, nem com problemas', async () => {
    let before = await snapshot()
    await diagnose()
    expect(await snapshot()).toEqual(before)

    await sync()
    await put('.harness/skills/nova/SKILL.md', '# Skill: nova\n')
    await put('CLAUDE.md', 'editado\n')
    await rm(at('.harness/skills/spec-reader'), { recursive: true })
    before = await snapshot()
    await diagnose()
    expect(await snapshot()).toEqual(before)
  })

  it('todo achado diz como resolver', async () => {
    await put('package.json', '{"devDependencies":{"@ai-harness/cli":"latest"}}')
    const { findings } = await diagnose()
    expect(findings.length).toBeGreaterThan(1)
    for (const f of findings) expect(f.fix, f.id).toBeTruthy()
    expect(findings[0].severity).toBe('error')
  })

  it('sem .harness/ aponta a instalação, e ainda o pacote de terceiro', async () => {
    await rm(at('.harness'), { recursive: true })
    await put('package.json', '{"dependencies":{"@ai-harness/cli":"latest"}}')
    const { findings, ok } = await diagnose()
    expect(findings.map(f => f.id)).toEqual(['harness-missing', 'third-party-package'])
    expect(ok).toBe(false)
  })
})

describe('doctor: pacote de terceiro', () => {
  it('encontra em workspaces, scripts, workflows e node_modules', async () => {
    await editJson('.harness/project-details.json', p => { p.structure.apps = ['apps/web'] })
    await put('apps/web/package.json', '{"devDependencies":{"@ai-harness/cli":"^0.1.0"}}')
    await put('package.json', JSON.stringify({ scripts: { ctx: 'npx -y harness sync', ok: 'harness sync' } }))
    await put('.github/workflows/ci.yml', '# npx harness\n- run: pnpm dlx @ai-harness/cli sync\n')
    await put('node_modules/@ai-harness/cli/package.json', '{"version":"0.1.0"}')

    expect((await find('third-party-package'))?.paths).toEqual([
      'apps/web/package.json: @ai-harness/cli@^0.1.0 (devDependencies)',
    ])
    expect((await find('third-party-npx'))?.paths).toEqual([
      '.github/workflows/ci.yml:2', 'package.json: script "ctx"',
    ])
    expect((await find('third-party-installed'))?.paths).toEqual(['node_modules/@ai-harness/cli'])
  })

  it('aceita a instalação a partir do código', async () => {
    await put('package.json', JSON.stringify({
      scripts: { ctx: 'npx harness sync' },
      devDependencies: { '@ai-harness/cli': 'file:../harness.tgz' },
    }))
    await put('node_modules/@ai-harness/cli/package.json', '{"version":"1.0.0"}')
    const thirdParty = async () => (await diagnose()).findings.filter(f => f.id.startsWith('third-party'))
    expect(await thirdParty()).toEqual([])

    await put('package.json', JSON.stringify({
      scripts: { ctx: 'npx harness sync' },
      devDependencies: { 'kit-harness': 'file:../kit-harness-1.0.0.tgz' },
    }))
    // o nome novo não encobre o pacote de terceiro que ficou em node_modules
    expect((await thirdParty()).map(f => f.id)).toEqual(['third-party-installed'])
    await rm(at('node_modules'), { recursive: true })
    expect(await thirdParty()).toEqual([])
  })

  it('não imprime credencial da URL da dependência', async () => {
    await put('package.json', '{"dependencies":{"@ai-harness/cli":"git+https://segredo@example.test/x"}}')
    expect(JSON.stringify(await diagnose())).not.toContain('segredo')
  })
})

describe('doctor: configuração', () => {
  it('JSON inválido, ausente ou sem a lista esperada é erro com o caminho', async () => {
    await put('.harness/harness.config.json', '{')
    await put('.harness/hooks/index.json', '{}')
    await rm(at('.harness/project-details.json'))
    expect((await find('invalid-json'))?.paths).toEqual([
      '.harness/harness.config.json: JSON inválido',
      '.harness/hooks/index.json: formato inesperado',
      '.harness/project-details.json: não existe',
    ])
  })

  it('config inválida e manifesto ilegível', async () => {
    await put('.harness/.state/generated.json', 'x')
    expect((await find('invalid-manifest'))?.severity).toBe('warning')
    await configure(c => { c.skills.targets = [] })
    expect((await find('invalid-config'))?.severity).toBe('error')
  })

  it('sync que lançaria erro vira achado', async () => {
    await configure(c => { c.skills.source = '.harness/nao-existe' })
    expect((await find('sync-fails'))?.message).toContain('nao-existe')
  })

  it('registry: token_env com nome não permitido é apontado', async () => {
    await configure(c => {
      c.registry = { scopes: { org: { skills_base_url: 'https://example.test/s', token_env: 'MYORG_GITHUB_TOKEN' } } }
    })
    expect((await find('registry-token-ignored'))?.paths).toEqual(['@org: MYORG_GITHUB_TOKEN'])
  })

  it('registry: HTTP, credencial (sem imprimir) e token ausente', async () => {
    await configure(c => {
      c.registry.skills_base_url = 'http://example.test/skills'
      c.registry.scopes = {
        org: { skills_base_url: 'https://user:segredo@example.test/s', token_env: 'HARNESS_TEST_UNSET' },
      }
    })
    const report = await diagnose()
    const byId = Object.fromEntries(report.findings.map(f => [f.id, f]))
    expect(byId['registry-http'].paths).toEqual(['registry.skills_base_url'])
    expect(byId['registry-credentials'].severity).toBe('error')
    expect(byId['registry-token'].severity).toBe('info')
    expect(JSON.stringify(report)).not.toContain('segredo')
  })

  it('ferramentas, arquivos registrados, caminhos e placeholders', async () => {
    await configure(c => {
      c.tools.cursor.enabled = c.tools['claude-code'].enabled = false
      c.tools.outra = { enabled: true, context_tokens_est: 1000 }
    })
    await editJson('.harness/project-details.json', p => {
      p.context_hints.critical_files = ['src/sumiu.ts', 'src/**/*.ts']
    })
    await rm(at('.harness/hooks/post-task.md'))
    expect((await find('unknown-tool'))?.message).toContain('outra')
    expect((await find('missing-file'))?.paths).toEqual(['.harness/hooks/post-task.md'])
    expect((await find('project-paths'))?.paths).toEqual(['src/sumiu.ts'])

    await configure(c => { c.tools['claude-code'].enabled = true; delete c.tools.outra })
    await editJson('.harness/project-details.json', p => { p.commands.lint = '' })
    expect((await find('placeholders'))?.paths).toContain('commands.lint')
    await configure(c => { c.tools['claude-code'].enabled = false })
    expect(await find('no-tools')).toBeDefined()
  })

  it('context_file separado precisa ser importado', async () => {
    await configure(c => { c.tools['claude-code'].context_file = '.claude/harness.md' })
    await put('CLAUDE.md', 'veja `.claude/harness.md`\n')
    expect((await find('context-not-imported'))?.fix).toContain('@.claude/harness.md')
    await put('CLAUDE.md', 'regras\n\n@./.claude/harness.md\n')
    expect(await find('context-not-imported')).toBeUndefined()
    await rm(at('CLAUDE.md'))
    await put('.claude/CLAUDE.md', '@harness.md\n')
    expect(await find('context-not-imported')).toBeUndefined()
  })

  it('orçamento de contexto', async () => {
    await sync()
    await configure(c => { c.tools['claude-code'].context_tokens_est = 1000 })
    expect((await find('context-budget'))?.paths?.[0]).toContain('CLAUDE.md')
    expect((await find('hooks-budget'))?.paths?.[0]).toContain('claude-code')
  })
})

describe('doctor: arquivos gerados', () => {
  beforeEach(sync)

  it('desatualizado, editado à mão e fora do index', async () => {
    await put('.harness/commands/shared/review.md', (await read('.harness/commands/shared/review.md')) + '\nnovo\n')
    await put('.claude/commands/harness/fix.md', 'mexido')
    await put('.harness/skills/nova/SKILL.md', '# Skill: nova\n')
    expect((await find('outdated'))?.paths).toEqual(expect.arrayContaining([
      '.claude/commands/harness/review.md', '.claude/skills/nova', '.harness/skills/nova/SKILL.min.md',
    ]))
    expect((await find('edited-generated'))?.paths).toEqual(['.claude/commands/harness/fix.md'])
    expect((await find('unregistered'))?.paths).toEqual(['.harness/skills/nova'])

    await sync()
    const { findings } = await diagnose()
    expect(findings.filter(f => f.severity !== 'info')).toEqual([])
  })

  it('o que o sync não consegue atualizar é erro', async () => {
    await put('.cursor/hooks.json', '{ // x\n}')
    await put('CLAUDE.md', (await read('CLAUDE.md')).replace('<!-- HARNESS:GENERATED:END -->', ''))
    const blocked = await find('sync-blocked')
    expect(blocked?.severity).toBe('error')
    expect(blocked?.paths?.map(p => p.split(':')[0])).toEqual(['.cursor/hooks.json', 'CLAUDE.md'])
  })

  it('arquivo e skill da pessoa com o mesmo nome são avisos', async () => {
    await rm(at('.harness/.state'), { recursive: true })
    await put('.cursor/rules/cmd-review.mdc', 'minha regra')
    // link no Linux/macOS, cópia (pasta) no Windows
    await rm(at('.claude/skills/spec-reader'), { recursive: true })
    await put('.claude/skills/spec-reader/SKILL.md', 'minha')
    expect((await find('file-conflict'))?.paths).toHaveLength(1)
    const skill = await find('skill-conflict')
    expect(skill?.severity).toBe('warning')
    expect(skill?.paths?.[0]).toContain('.claude/skills/spec-reader')
  })

  it('clone novo: defasado sem registro não é conflito nem formato antigo, e o sync resolve', async () => {
    await rm(at('.harness/.state'), { recursive: true })
    await put('.harness/commands/shared/review.md', (await read('.harness/commands/shared/review.md')) + '\nnovo\n')
    const { findings } = await diagnose()
    const ids = findings.map(f => f.id)
    expect(findings.find(f => f.id === 'unrecorded-generated')?.paths).toEqual([
      '.claude/commands/harness/review.md', '.cursor/rules/cmd-review.mdc',
    ])
    expect(ids).not.toContain('file-conflict')
    expect(ids).not.toContain('legacy-format')

    await sync()
    expect((await diagnose()).findings.filter(f => f.severity !== 'info')).toEqual([])
  })

  it('clone novo: gerado de um command removido é sobra', async () => {
    await rm(at('.harness/.state'), { recursive: true })
    await editJson('.harness/commands/index.json', v => {
      v.commands = v.commands.filter((c: any) => c.name !== '/review')
    })
    await put('.claude/commands/harness/meu.md', 'meu comando')
    expect((await find('legacy-leftover'))?.paths).toEqual([
      '.claude/commands/harness/review.md', '.cursor/rules/cmd-review.mdc',
    ])
  })

  it('pasta de ferramenta que leva para fora do projeto é erro', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'harness-outside-'))
    try {
      await rm(at('.github'), { recursive: true, force: true })
      await linkDir(outside, at('.github'))
      const blocked = await find('sync-blocked')
      expect(blocked?.severity).toBe('error')
      expect(blocked?.paths).toEqual(['.github/skills: o caminho leva para fora do projeto'])
      expect(await find('skill-conflict')).toBeUndefined()
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('ferramenta desligada deixa órfãos', async () => {
    await configure(c => { c.tools['claude-code'].enabled = false })
    const orphans = await find('orphan-generated')
    expect(orphans?.paths).toEqual(expect.arrayContaining(['CLAUDE.md', '.claude/commands/harness/fix.md']))
    expect(orphans?.paths?.some(p => p.startsWith('.cursor/') || p.startsWith('.harness/'))).toBe(false)
  })
})

describe('doctor: instalações antigas', () => {
  const OLD_MDC = '---\ndescription: x\nalwaysApply: false\nglobs: []\n---\n\n# Command: /velho\n'

  it('formato antigo, regra órfã e mirrors', async () => {
    await put('CLAUDE.md', '# CLAUDE.md — x\n\n> Gerado pelo harness sync. Não edite manualmente.\nvelho')
    await put('.cursor/rules/cmd-velho.mdc', OLD_MDC)
    await put('.cursor/rules/minha.mdc', 'minha')
    await put('.cursor/skills/_harness/skills/x/SKILL.md', 'x')
    await put('.harness/skills/_harness/x.md', 'x')
    expect((await find('legacy-format'))?.paths).toContain('CLAUDE.md')
    expect((await find('legacy-leftover'))?.paths).toEqual([
      '.cursor/rules/cmd-velho.mdc', '.cursor/skills/_harness', '.harness/skills/_harness',
    ])
  })

  it('link da pasta inteira é só informação; link quebrado é aviso', async () => {
    await mkdir(at('.claude'))
    await linkDir('../.harness/skills', at('.claude/skills'))
    await mkdir(at('.github/skills'), { recursive: true })
    await linkDir('../../nada', at('.github/skills/outra'))
    expect(await find('legacy-folder-link')).toMatchObject({ severity: 'info', paths: ['.claude/skills'] })
    expect(await find('broken-link')).toMatchObject({ severity: 'warning', paths: ['.github/skills/outra'] })
  })

  it('mirror que cairia dentro da fonte por link antigo é erro', async () => {
    await configure(c => { delete c.skills })
    await mkdir(at('.cursor'))
    await linkDir('../.harness/skills', at('.cursor/skills'))
    expect((await find('sync-blocked'))?.paths?.[0]).toContain('.harness/')
  })

  it('.gitignore antigo escondendo CLAUDE.md da pessoa', async () => {
    await put('.gitignore', '# AI Harness — gerado pelo sync\nCLAUDE.md\n')
    await put('CLAUDE.md', 'meu texto\n')
    expect((await find('legacy-gitignore'))?.paths).toEqual(['CLAUDE.md'])
  })
})

describe('doctor: saída', () => {
  const run = async (...args: string[]) => {
    process.exitCode = undefined
    log.mockClear()
    await runDoctor(args)
    return { code: process.exitCode ?? 0, out: String(log.mock.calls[0][0]), calls: log.mock.calls.length }
  }

  it('código 1 com erro; aviso só com --strict; info nunca', async () => {
    await sync()
    expect((await run('--strict')).code).toBe(0)
    await rm(at('CLAUDE.md'))
    expect((await run()).code).toBe(0)
    expect((await run('--strict')).code).toBe(1)
    await put('package.json', '{"dependencies":{"@ai-harness/cli":"latest"}}')
    expect((await run()).code).toBe(1)
  })

  it('--json imprime só o JSON, e flag desconhecida falha', async () => {
    const { out, calls } = await run('--json')
    expect(calls).toBe(1)
    expect(JSON.parse(out)).toMatchObject({ ok: true, summary: { errors: 0 } })
    await expect(runDoctor(['--fix'])).rejects.toThrow('--fix')
  })

  it('resume listas longas', () => {
    const paths = Array.from({ length: 12 }, (_, i) => `arquivo-${i}`)
    const text = formatDoctorReport({
      ok: true,
      summary: { errors: 0, warnings: 1, infos: 0 },
      findings: [{ id: 'x', severity: 'warning', message: 'm', fix: 'f', paths }],
    })
    expect(text).toContain('... e mais 4')
    expect(text).not.toContain('arquivo-9')
  })
})

describe('doctor: entradas difíceis', () => {
  it('config malformada vira achado, sem derrubar o relatório', async () => {
    await put('.harness/commands/index.json', '{"commands":[null]}')
    await configure(c => { c.context_strategy.always_load = 'core/rules.md' })
    expect((await find('invalid-json'))?.paths).toEqual([
      '.harness/commands/index.json: formato inesperado',
      '.harness/harness.config.json: formato inesperado',
    ])
  })

  it('segue @import aninhado e ignora o que está em código', async () => {
    await configure(c => { c.tools['claude-code'].context_file = 'docs/ai.md' })
    await sync()
    await put('CLAUDE.md', 'veja `@docs/ai.md`\n\n```\n@docs/ai.md\n```\n')
    expect(await find('context-not-imported')).toBeDefined()
    await put('CLAUDE.md', '@AGENTS.md\n')
    await put('AGENTS.md', '@docs/ai.md\n')
    expect(await find('context-not-imported')).toBeUndefined()
    await rm(at('CLAUDE.md'))
    await put('.claude/CLAUDE.md', '@../docs/ai.md\n')
    expect(await find('context-not-imported')).toBeUndefined()
  })

  it('.claude/rules não precisa de import', async () => {
    await configure(c => { c.tools['claude-code'].context_file = '.claude/rules/harness.md' })
    await sync()
    expect(await find('context-not-imported')).toBeUndefined()
  })

  it('workspaces do package.json e Dockerfile; echo não conta', async () => {
    await put('package.json', '{"workspaces":["apps/*"],"scripts":{"x":"echo \\"nao rode npx harness aqui\\""}}')
    await put('apps/api/package.json', '{"scripts":{"a":"npm x harness sync","b":"npx \\"harness\\" sync"}}')
    await put('apps/api/Dockerfile', '# npx harness\nRUN bun x harness sync\n')
    expect((await find('third-party-npx'))?.paths).toEqual([
      'apps/api/Dockerfile:2', 'apps/api/package.json: script "a"', 'apps/api/package.json: script "b"',
    ])
  })

  it('conhecimento preenchido não gera aviso', async () => {
    await put('.harness/core/glossary.md', '# Glossário\n\n---\n\n## Pedido\nCompra confirmada\n')
    await put('.harness/memory/mistakes.md', '# Erros\n\n---\n\n## 2026-01-01 — build\nrodar antes\n')
    expect(await find('empty-knowledge')).toBeUndefined()
  })

  it('bloco do .gitignore incompleto é desatualização', async () => {
    await put('.gitignore', '# >>> AI Harness (gerado; não edite este bloco)\n.harness/.state/\n# <<< AI Harness\n')
    expect((await find('outdated'))?.paths).toContain('.gitignore')
    await sync()
    expect(await find('outdated')).toBeUndefined()
  })

  it('clone sem os ignorados não acusa gerado sem registro', async () => {
    await sync()
    for (const p of ['.harness/.state', '.harness/skills/_index.md', '.harness/commands/_index.md', '.harness/hooks/_index.md']) {
      await rm(at(p), { recursive: true, force: true })
    }
    for (const e of (await readdir(at('.harness/skills'))).filter(n => !n.includes('.'))) await rm(at('.harness/skills', e, 'SKILL.min.md'), { force: true })
    expect(await find('unrecorded-generated')).toBeUndefined()
  })
})

describe('doctor: não acusa a mais', () => {
  it('órfão já apagado sai do relatório', async () => {
    await sync()
    await configure(c => { c.tools['claude-code'].enabled = false })
    const paths = (await find('orphan-generated'))?.paths ?? []
    expect(paths.length).toBeGreaterThan(0)
    for (const path of paths) await rm(at(path), { recursive: true, force: true })
    expect(await find('orphan-generated')).toBeUndefined()
  })

  it('link quebrado não aparece também como conflito de skill', async () => {
    await sync()
    await rm(at('.claude/skills/spec-reader'), { recursive: true })
    await linkDir('../../nada', at('.claude/skills/spec-reader'))
    expect((await find('broken-link'))?.paths).toEqual(['.claude/skills/spec-reader'])
    expect(await find('skill-conflict')).toBeUndefined()
  })

  it('espelho registrado de ferramenta desligada é órfão, não sobra', async () => {
    await configure(c => { delete c.skills })
    await sync()
    await configure(c => { c.tools.cursor.enabled = false })
    expect((await find('legacy-leftover'))?.paths ?? []).not.toContain('.cursor/skills')
    expect((await find('orphan-generated'))?.paths?.some(p => p.startsWith('.cursor/skills/'))).toBe(true)
  })

  it('manifesto ilegível (só aviso) não interrompe as demais verificações', async () => {
    await put('.harness/.state/generated.json', 'x')
    expect(await find('outdated')).toBeDefined()
  })

  it('espelho bloqueado vira achado sem imprimir nada', async () => {
    await configure(c => { delete c.skills })
    await mkdir(at('.cursor'))
    await linkDir('../.harness/skills', at('.cursor/skills'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    log.mockClear()
    warn.mockClear()
    expect(await find('sync-blocked')).toBeDefined()
    expect(warn).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
  })
})
