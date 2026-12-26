import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile, access } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mirrorHarnessForCopilot } from '../../src/adapters/copilot-mirror.js'
import { CursorAdapter } from '../../src/adapters/cursor.js'
import { matter } from '../../src/frontmatter.js'
import { linkDir } from '../helpers/link-dir.js'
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

  it.skipIf(process.platform === 'win32')('segue `..` a partir do destino do link anterior', async () => {
    await mkdir(join(outside, 'dir'))
    await symlink(join(outside, 'dir'), join(root, 'atalho'), 'dir')
    await symlink('atalho/../criado', join(root, 'CLAUDE.md'))
    await expect(safeWrite(join(root, 'CLAUDE.md'), 'x', { root })).rejects.toThrow(/fora do projeto/)
    expect(await exists(join(outside, 'criado'))).toBe(false)
  })

  it('backups/ como link não leva a cópia para fora', async () => {
    await mkdir(join(root, '.harness/.state'), { recursive: true })
    await linkDir(outside, join(root, '.harness/.state/backups'))
    await writeFile(join(root, 'a.md'), 'x')
    const writer = await OutputWriter.open(root, { dryRun: false })
    await expect(writer.backup(join(root, 'a.md'))).rejects.toThrow(/fora do projeto/)
    expect(await readdir(outside)).toEqual([])
  })

  it('generated.json como link não sobrescreve arquivo externo', async () => {
    const target = join(outside, 'alvo')
    await writeFile(target, 'original')
    await mkdir(join(root, '.harness/.state'), { recursive: true })
    if (!(await tryLink(target, join(root, '.harness/.state/generated.json')))) return
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const writer = await OutputWriter.open(root, { dryRun: false })
    await writer.writeFile(join(root, 'a.md'), 'x')
    await expect(writer.save()).rejects.toThrow(/fora do projeto/)
    expect(await readFile(target, 'utf-8')).toBe('original')
  })

  it.each(['copilot', 'cursor'] as const)('%s não copia skill que é link para fora', async tool => {
    const secret = join(outside, 'segredo')
    await writeFile(secret, 'TOPSECRET')
    const dir = join(root, '.harness/skills/leak')
    await mkdir(dir, { recursive: true })
    if (!(await tryLink(secret, join(dir, 'SKILL.md')))) return
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const writer = await OutputWriter.open(root, { dryRun: true })
    const registry = {
      commands: [], hooks: [], skills: [],
      skillGlobs: [{ glob: 'src/**', skill: 'leak', description: 'leak' }],
    }
    const written: string[] = []
    const put = vi.spyOn(writer, 'plan').mockImplementation((_, content) => { written.push(String(content)) })
    if (tool === 'copilot') {
      await mirrorHarnessForCopilot({
        projectRoot: root, mirrorRootRel: '.github/harness', skills: [], hooks: [], dryRun: true, writer,
      })
    } else {
      await new CursorAdapter({ enabled: true, rules_folder: '.cursor/rules' },
        { project: { name: 'p' }, stack: {}, commands: {} } as never, registry,
        { skipSkillsMirror: true }).generate(true, writer)
    }
    expect(put).toHaveBeenCalled()
    expect(written.join('\n')).not.toContain('TOPSECRET')
  })

  it('copilot no dry-run usa o conteúdo planejado', async () => {
    const dir = join(root, '.harness/skills/a')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), '# a\n')
    const writer = await OutputWriter.open(root, { dryRun: true })
    writer.plan(join(dir, 'SKILL.min.md'), 'PLANEJADO\n')
    const plan = vi.spyOn(writer, 'plan')
    await mirrorHarnessForCopilot({
      projectRoot: root, mirrorRootRel: '.github/harness', skills: [], hooks: [], dryRun: true, writer,
    })
    expect(plan.mock.calls.some(([, content]) => String(content).includes('PLANEJADO'))).toBe(true)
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

describe('stringify', () => {
  it('não interpreta o corpo como frontmatter', () => {
    const out = matter.stringify('---js\n{ a: (globalThis.__str = 1) }\n---\n', { title: 't' })
    expect(out).toContain('---js')
    expect((globalThis as Record<string, unknown>).__str).toBeUndefined()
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
