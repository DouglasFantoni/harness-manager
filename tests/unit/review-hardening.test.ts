import { mkdtemp, mkdir, readFile, rm, symlink, writeFile, access } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matter } from '../../src/frontmatter.js'
import { mergeRegistryDefaults, resolveAuthToken } from '../../src/registry-remote.js'
import { OutputWriter, safeWrite } from '../../src/safe-write.js'
import { generateSkillMinFiles } from '../../src/skill-minifier.js'

let root: string
let outside: string
const exists = (p: string) => access(p).then(() => true, () => false)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'h-rev-'))
  outside = await mkdtemp(join(tmpdir(), 'h-out-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

/** Symlink de arquivo exige Modo Desenvolvedor no Windows. */
const tryLink = (target: string, path: string) => symlink(target, path, 'file').then(() => true, () => false)

describe('frontmatter', () => {
  it.each(['js', 'javascript', 'JS'])('não executa frontmatter ---%s', lang => {
    const flag = `__ran_${lang}`
    expect(() => matter(`---${lang}\n{ a: (globalThis.${flag} = 1) }\n---\ntexto`)).toThrow(/não é suportado/)
    expect((globalThis as Record<string, unknown>)[flag]).toBeUndefined()
  })
})

describe('gravações fora do projeto', () => {
  it('recusa link pendente que aponta para fora', async () => {
    const target = join(outside, 'criado')
    if (!(await tryLink(target, join(root, 'CLAUDE.md')))) return
    const writer = await OutputWriter.open(root, { dryRun: false })
    const result = await writer.writeBlock(join(root, 'CLAUDE.md'), 'x')
    expect(result.status).toBe('conflict')
    await expect(safeWrite(join(root, 'CLAUDE.md'), 'x', { root })).rejects.toThrow(/fora do projeto/)
    expect(await exists(target)).toBe(false)
  })

  it('SKILL.min.md como link não sobrescreve arquivo externo', async () => {
    const target = join(outside, 'bashrc')
    await writeFile(target, 'original')
    const dir = join(root, '.harness/skills/evil')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), '# evil\n')
    if (!(await tryLink(target, join(dir, 'SKILL.min.md')))) return
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await generateSkillMinFiles()
    expect(await readFile(target, 'utf-8')).toBe('original')
  })

  it('dry-run entrega aos adapters o conteúdo planejado', async () => {
    const writer = await OutputWriter.open(root, { dryRun: true })
    await writer.writeFile(join(root, 'a.md'), 'novo')
    expect(await writer.read(join(root, 'a.md'))).toBe('novo')
    expect(await exists(join(root, 'a.md'))).toBe(false)
  })
})

describe('token_env', () => {
  const config = mergeRegistryDefaults({
    scopes: { acme: { skills_base_url: 'https://acme.example.com/s', token_env: 'AWS_SECRET_ACCESS_KEY' } },
  })
  const url = 'https://acme.example.com/s/x/SKILL.md'

  it('não envia uma variável qualquer do ambiente', () => {
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'segredo')
    vi.stubEnv('HARNESS_REGISTRY_TOKEN', '')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(resolveAuthToken(url, { config, scope: 'acme' })).toBeUndefined()
  })

  it('envia quando a pessoa libera a variável', () => {
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'segredo')
    vi.stubEnv('HARNESS_ALLOWED_TOKEN_ENVS', 'AWS_SECRET_ACCESS_KEY')
    expect(resolveAuthToken(url, { config, scope: 'acme' })).toBe('segredo')
  })
})
