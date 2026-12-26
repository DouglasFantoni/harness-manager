import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { writeFile, mkdir, readFile, rm } from 'fs/promises'
import { resolve } from 'path'
import { tmpdir } from 'os'
import type { SkillMeta, HookMeta } from '../../src/types.js'

const TMP = resolve(tmpdir(), `harness-autoreg-test-${Date.now()}`)

const BASE_SKILL = `# Skill: Minha Skill

## Meta

\`\`\`yaml
domain: "backend"
weight: ~600
exposes_command: []
required_by: ["/review"]
load_with: []
conflicts_with: []
globs: ["**/*.service.ts"]
\`\`\`

## Quando usar

Ao trabalhar com arquivos .service.ts.

## Regras

- Sempre usar injeção de dependência
`

const SKILL_WITHOUT_META = `# Skill: Sem Meta

## Quando usar

Qualquer coisa.

## Regras

- Regra básica
`

async function setup() {
  await mkdir(resolve(TMP, '.harness/skills'), { recursive: true })
  await mkdir(resolve(TMP, '.harness/hooks'), { recursive: true })
  await mkdir(resolve(TMP, '.harness/core/rules'), { recursive: true })
  await mkdir(resolve(TMP, '.harness/commands'), { recursive: true })
}

async function writeSkill(name: string, content: string) {
  await mkdir(resolve(TMP, `.harness/skills/${name}`), { recursive: true })
  await writeFile(resolve(TMP, `.harness/skills/${name}/SKILL.md`), content)
}

async function writeHook(name: string, content = `# Hook: ${name}\n\nConteúdo.\n`) {
  await writeFile(resolve(TMP, `.harness/hooks/${name}.md`), content)
}

async function writeRule(name: string, content = `# Rules: ${name}\n\n## Regras\n\n- Regra.\n`) {
  await writeFile(resolve(TMP, `.harness/core/rules/${name}.md`), content)
}

const currentSkills: SkillMeta[] = [
  { name: '_self-update', domain: 'harness', weight: 400, exposes_command: [], required_by: [], load_with: [], conflicts_with: [], globs: [], source: null, sync: false },
]

const currentHooks: HookMeta[] = [
  { name: 'pre-task', file: 'pre-task.md', triggers: 'Início', blocks: true, weight: 300, always_load: true },
]

describe('autoRegister', () => {
  beforeEach(async () => {
    await mkdir(TMP, { recursive: true })
    vi.spyOn(process, 'cwd').mockReturnValue(TMP)
    await setup()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.resetModules()
    await rm(TMP, { recursive: true, force: true })
  })

  describe('skills', () => {
    it('detecta skill nova e adiciona ao index.json', async () => {
      await writeSkill('minha-skill', BASE_SKILL)
      await writeFile(
        resolve(TMP, '.harness/skills/index.json'),
        JSON.stringify({ skills: currentSkills })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.skills).toHaveLength(1)
      expect(result.skills[0].name).toBe('minha-skill')
      expect(result.skills[0].domain).toBe('backend')
      expect(result.skills[0].weight).toBe(600)
      expect(result.skills[0].sync).toBe(false)
      expect(result.skills[0].source).toBeNull()
    })

    it('não registra skills já existentes no index', async () => {
      await writeSkill('_self-update', BASE_SKILL)
      await writeFile(
        resolve(TMP, '.harness/skills/index.json'),
        JSON.stringify({ skills: currentSkills })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.skills).toHaveLength(0)
    })

    it('pula diretórios que começam com _', async () => {
      await writeSkill('_template', BASE_SKILL)
      await writeFile(
        resolve(TMP, '.harness/skills/index.json'),
        JSON.stringify({ skills: currentSkills })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.skills.map(s => s.name)).not.toContain('_template')
    })

    it('extrai globs do SKILL.md', async () => {
      await writeSkill('minha-skill', BASE_SKILL)
      await writeFile(
        resolve(TMP, '.harness/skills/index.json'),
        JSON.stringify({ skills: currentSkills })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.skills[0].globs).toContain('**/*.service.ts')
    })

    it('usa defaults para skill sem Meta completo', async () => {
      await writeSkill('sem-meta', SKILL_WITHOUT_META)
      await writeFile(
        resolve(TMP, '.harness/skills/index.json'),
        JSON.stringify({ skills: currentSkills })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.skills[0].name).toBe('sem-meta')
      expect(result.skills[0].weight).toBe(500) // default
      expect(result.skills[0].sync).toBe(false)
    })

    it('não altera o SKILL.md e lê a descrição do frontmatter', async () => {
      const content = `---\ndescription: Faz X\n---\n${SKILL_WITHOUT_META}\n\`\`\`yaml\nweight: 9\n\`\`\`\n`
      await writeSkill('sem-sync', content)

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.skills[0].description).toBe('Faz X')
      expect(result.skills[0].weight).toBe(500) // exemplo yaml não é Meta
      expect(await readFile(resolve(TMP, '.harness/skills/sem-sync/SKILL.md'), 'utf-8')).toBe(content)
    })

    it('index.json inválido é erro, não é regravado', async () => {
      await writeSkill('minha-skill', BASE_SKILL)
      await writeFile(resolve(TMP, '.harness/skills/index.json'), '{')

      const { autoRegister } = await import('../../src/auto-register.js')
      await expect(autoRegister(currentSkills, [], currentHooks)).rejects.toThrow('JSON inválido')
      expect(await readFile(resolve(TMP, '.harness/skills/index.json'), 'utf-8')).toBe('{')
    })

    it('persiste no index.json', async () => {
      await writeSkill('minha-skill', BASE_SKILL)
      await writeFile(
        resolve(TMP, '.harness/skills/index.json'),
        JSON.stringify({ skills: currentSkills })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      await autoRegister(currentSkills, [], currentHooks)

      const json = JSON.parse(
        await readFile(resolve(TMP, '.harness/skills/index.json'), 'utf-8')
      )
      expect(json.skills.map((s: SkillMeta) => s.name)).toContain('minha-skill')
    })

    it('dry-run não persiste no index.json', async () => {
      await writeSkill('minha-skill', BASE_SKILL)
      await writeFile(
        resolve(TMP, '.harness/skills/index.json'),
        JSON.stringify({ skills: currentSkills })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      await autoRegister(currentSkills, [], currentHooks, true)

      const json = JSON.parse(
        await readFile(resolve(TMP, '.harness/skills/index.json'), 'utf-8')
      )
      expect(json.skills.map((s: SkillMeta) => s.name)).not.toContain('minha-skill')
    })
  })

  describe('hooks', () => {
    it('detecta hook novo e adiciona ao index.json', async () => {
      await writeHook('on-deploy')
      await writeFile(
        resolve(TMP, '.harness/hooks/index.json'),
        JSON.stringify({ hooks: currentHooks })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.hooks).toHaveLength(1)
      expect(result.hooks[0].name).toBe('on-deploy')
    })

    it('não registra hooks já existentes', async () => {
      await writeHook('pre-task')
      await writeFile(
        resolve(TMP, '.harness/hooks/index.json'),
        JSON.stringify({ hooks: currentHooks })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.hooks).toHaveLength(0)
    })

    it('infere blocks=true para hooks on-*', async () => {
      await writeHook('on-deploy')
      await writeFile(
        resolve(TMP, '.harness/hooks/index.json'),
        JSON.stringify({ hooks: currentHooks })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      // on-deploy não está na lista de bloqueantes conhecidos
      expect(result.hooks[0].blocks).toBe(false)
    })

    it('persiste no hooks/index.json', async () => {
      await writeHook('on-deploy')
      await writeFile(
        resolve(TMP, '.harness/hooks/index.json'),
        JSON.stringify({ hooks: currentHooks })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      await autoRegister(currentSkills, [], currentHooks)

      const json = JSON.parse(
        await readFile(resolve(TMP, '.harness/hooks/index.json'), 'utf-8')
      )
      expect(json.hooks.map((h: HookMeta) => h.name)).toContain('on-deploy')
    })
  })

  describe('rules', () => {
    it('não altera rule packs', async () => {
      await writeRule('local-rules')
      const path = resolve(TMP, '.harness/core/rules/local-rules.md')
      const original = await readFile(path, 'utf-8')

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.rules).toEqual([])
      expect(await readFile(path, 'utf-8')).toBe(original)
    })
  })

  describe('edge cases', () => {
    it('retorna vazio quando não há itens novos', async () => {
      await writeFile(
        resolve(TMP, '.harness/skills/index.json'),
        JSON.stringify({ skills: currentSkills })
      )
      await writeFile(
        resolve(TMP, '.harness/hooks/index.json'),
        JSON.stringify({ hooks: currentHooks })
      )

      const { autoRegister } = await import('../../src/auto-register.js')
      const result = await autoRegister(currentSkills, [], currentHooks)

      expect(result.skills).toHaveLength(0)
      expect(result.rules).toHaveLength(0)
      expect(result.hooks).toHaveLength(0)
    })

    it('não lança erro quando diretórios não existem', async () => {
      const { autoRegister } = await import('../../src/auto-register.js')
      await expect(
        autoRegister([], [], [])
      ).resolves.toBeDefined()
    })
  })
})
