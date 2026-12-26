import { readdir, readFile } from 'fs/promises'
import { join, resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { extractVersion, injectLocalMeta } from '../../src/remote-meta.js'
import { keepLocalFrontmatter, renameInFrontmatter, splitFrontmatter } from '../../src/skill-frontmatter.js'

const repo = resolve(__dirname, '../..')
const WITH = '---\nname: nestjs\ndescription: "Convenções"\n---\n\n# Skill: NestJS\n'
const WITHOUT = '# Skill: NestJS\n\n## Quando usar\n\nSempre.\n'

describe('skills do scaffold e da registry', () => {
  for (const base of ['scaffold/skills', 'registry/skills']) {
    it(`${base}: todas têm name e description`, async () => {
      const dirs = (await readdir(join(repo, base), { withFileTypes: true })).filter(d => d.isDirectory())
      expect(dirs.length).toBeGreaterThan(0)
      for (const { name } of dirs) {
        const { data } = splitFrontmatter(await readFile(join(repo, base, name, 'SKILL.md'), 'utf-8'))
        expect(data.name).toBe(name === '_template' ? 'nome-da-skill' : name)
        expect(String(data.description ?? '').length).toBeGreaterThan(20)
        expect(String(data.description)).not.toContain('{{')
      }
    })
  }

  it('a versão no manifest acompanha o Meta', async () => {
    const manifest = JSON.parse(await readFile(join(repo, 'registry/manifest.json'), 'utf-8'))
    for (const s of manifest.skills) {
      const content = await readFile(join(repo, 'registry/skills', s.name, 'SKILL.md'), 'utf-8')
      expect(extractVersion(content)).toBe(s.version)
    }
  })
})

describe('frontmatter', () => {
  it('é opcional e YAML inválido não quebra, nem na segunda leitura', () => {
    expect(splitFrontmatter(WITHOUT)).toEqual({ data: {}, body: WITHOUT })
    const invalid = '---\nname: [\n---\ncorpo\n'
    expect(splitFrontmatter(invalid).body).toBe(invalid)
    expect(splitFrontmatter(invalid).body).toBe(invalid)
  })

  it('continua no topo depois do Meta local', () => {
    const out = injectLocalMeta(WITH, { source: 'https://exemplo.test/SKILL.md' })
    expect(out.startsWith('---\nname: nestjs\n')).toBe(true)
    expect(out.indexOf('## Meta')).toBeGreaterThan(out.indexOf('# Skill: NestJS'))
  })

  it('ajusta só o name ao nome da pasta, preservando CRLF', () => {
    expect(renameInFrontmatter(WITH.replace(/\n/g, '\r\n'), 'org-nestjs'))
      .toBe(WITH.replace('name: nestjs', 'name: org-nestjs').replace(/\n/g, '\r\n'))
    expect(renameInFrontmatter(WITH, 'nestjs')).toBe(WITH)
    expect(renameInFrontmatter(WITHOUT, 'x')).toBe(WITHOUT)
  })

  it('mantém o frontmatter local quando o remoto não tem', () => {
    expect(keepLocalFrontmatter(WITHOUT, WITH).startsWith('---\nname: nestjs\n')).toBe(true)
    expect(keepLocalFrontmatter(WITH, WITHOUT)).toBe(WITH)
    expect(keepLocalFrontmatter(WITHOUT, WITHOUT)).toBe(WITHOUT)
  })
})
