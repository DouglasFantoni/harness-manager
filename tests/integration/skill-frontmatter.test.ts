import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mirrorHarnessForCopilot } from '../../src/adapters/copilot-mirror.js'
import { mirrorHarnessAgentSkills } from '../../src/adapters/cursor-mirror-skills.js'
import { autoRegister } from '../../src/auto-register.js'
import { runSkillAdd, runSkillSync } from '../../src/commands/skill-sync.js'

const NEW = `---
name: nova
description: "Descrição do frontmatter"
license: MIT
---

# Skill: Nova

## Quando usar

Texto do quando usar.
`
const OLD = '# Skill: Antiga\n\n## Quando usar\n\nParágrafo antigo.\n'
const BROKEN = '---\ndescription: [\n---\n\n# Skill: Quebrada\n'

let root: string
const put = async (path: string, content: string) => {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), content)
}
const get = (path: string) => readFile(join(root, path), 'utf-8')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-frontmatter-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('sync com skills novas, antigas e com YAML inválido', () => {
  const sources = { nova: NEW, antiga: OLD, quebrada: BROKEN }

  beforeEach(async () => {
    for (const [name, content] of Object.entries(sources)) await put(`.harness/skills/${name}/SKILL.md`, content)
    await put('.harness/skills/index.json', '{ "skills": [] }')
  })

  it('registra e espelha todas sem tocar nos SKILL.md', async () => {
    const { skills } = await autoRegister([], [], [])
    const description = Object.fromEntries(skills.map(s => [s.name, s.description]))
    expect(description.nova).toBe('Descrição do frontmatter')
    expect(description.antiga).toBeUndefined()

    await mirrorHarnessAgentSkills({ projectRoot: root, mirrorRootRel: '.cursor/skills/_harness', dryRun: false })
    await mirrorHarnessForCopilot({ projectRoot: root, mirrorRootRel: '.github/harness', skills, hooks: [], dryRun: false })

    const mirror = (name: string) => get(`.cursor/skills/_harness/skills/${name}/SKILL.md`)
    const nova = await mirror('nova')
    expect(nova.startsWith('---\nname: "nova"\ndescription: "Descrição do frontmatter"\nlicense: "MIT"\n---\n')).toBe(true)
    expect(nova.match(/^---$/gm)).toHaveLength(2)
    expect(await mirror('antiga')).toBe(`---\nname: "antiga"\ndescription: "Parágrafo antigo."\n---\n${OLD}`)
    expect(await mirror('quebrada')).toContain('description: "Harness skill: quebrada"')
    expect(await get('.github/harness/skills/nova.md')).not.toContain('license: MIT')

    for (const [name, content] of Object.entries(sources)) {
      expect(await get(`.harness/skills/${name}/SKILL.md`)).toBe(content)
    }
  })
})

describe('skill-add e skill-sync', () => {
  const remote = (version: string, frontmatter = true) =>
    `${frontmatter ? '---\nname: payroll\ndescription: "Folha"\n---\n\n' : ''}# Skill: Payroll\n\n## Meta\n\n\`\`\`yaml\nversion: "${version}"\n\`\`\`\n`
  const serve = (body: string) =>
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => body })))
  const skill = '.harness/skills/acme-payroll/SKILL.md'

  beforeEach(async () => {
    await put('.harness/harness.config.json', JSON.stringify({
      version: '1.0.0',
      tools: {},
      context_strategy: { always_load: [], load_on_demand: [], never_load: [] },
      registry: { scopes: { acme: { skills_base_url: 'https://private.test/skills' } } },
    }))
  })

  it('instala com name igual ao da pasta e o mantém ao atualizar', async () => {
    serve(remote('1.0.0'))
    await runSkillAdd(['@acme/payroll'])
    expect(await get(skill)).toMatch(/^---\nname: acme-payroll\ndescription: "Folha"\n---\n/)

    // o remoto deixou de ter frontmatter: o local fica
    serve(remote('1.1.0', false))
    await runSkillSync([])
    const updated = await get(skill)
    expect(updated).toMatch(/^---\nname: acme-payroll\n/)
    expect(updated).toContain('version: "1.1.0"')
  })
})
