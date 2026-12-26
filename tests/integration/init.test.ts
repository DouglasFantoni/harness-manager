import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runInit } from '../../src/commands/init.js'

let root: string
const at = (...p: string[]) => join(root, ...p)
const read = (p: string) => readFile(at(p), 'utf-8')
const backups = () => readdir(at('.harness/.state/backups')).catch(() => [] as string[])

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-init-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('init --force', () => {
  it('preserva memória, regras e config; atualiza o scaffold com backup', async () => {
    await runInit([])
    for (const f of ['memory/decisions.md', 'core/rules.md', 'core/glossary.md']) {
      await appendFile(at('.harness', f), '\n## minha linha\n')
    }
    const config = JSON.parse(await read('.harness/harness.config.json'))
    delete config.skills
    await writeFile(at('.harness/harness.config.json'), JSON.stringify(config))
    await appendFile(at('.harness/hooks/pre-task.md'), '\nhook meu\n')
    const index = JSON.parse(await read('.harness/commands/index.json'))
    index.commands = [{ name: '/meu', file: 'shared/meu.md', description: 'x', supported_by: [], requires: [], globs: [] }]
    await writeFile(at('.harness/commands/index.json'), JSON.stringify(index))

    await runInit(['--force'])

    for (const f of ['memory/decisions.md', 'core/rules.md', 'core/glossary.md']) {
      expect(await read(join('.harness', f))).toContain('## minha linha')
    }
    expect(JSON.parse(await read('.harness/harness.config.json')).skills).toBeUndefined()
    expect(await read('.harness/hooks/pre-task.md')).not.toContain('hook meu')
    const [stamp] = await backups()
    expect(await read(`.harness/.state/backups/${stamp}/.harness/hooks/pre-task.md`)).toContain('hook meu')
    const names = JSON.parse(await read('.harness/commands/index.json')).commands.map((c: any) => c.name)
    expect(names[0]).toBe('/meu')
    expect(names).toContain('/review')

    const before = await backups()
    await runInit(['--force'])
    expect(await backups()).toEqual(before)
  })

  it('para antes de gravar se um index.json está inválido', async () => {
    await mkdir(at('.harness/hooks'), { recursive: true })
    await writeFile(at('.harness/hooks/index.json'), '{')
    await expect(runInit(['--force'])).rejects.toThrow('inválido')
    expect(await readdir(at('.harness'))).toEqual(['hooks'])
  })
})
