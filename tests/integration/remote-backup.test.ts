import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runRuleAdd, runRuleSync } from '../../src/commands/rule-sync.js'
import { runSkillAdd, runSkillSync } from '../../src/commands/skill-sync.js'

const body = (version: string, rule: string) =>
  `# Item\n\n## Meta\n\n\`\`\`yaml\nversion: "${version}"\ndomain: "backend"\n\`\`\`\n\n## Regras\n\n- ${rule}\n`
const custom = (text: string) =>
  `\n## Customizações do projeto\n\n<!-- HARNESS:CUSTOM:START -->\n${text}\n<!-- HARNESS:CUSTOM:END -->\n`

describe.each([
  { kind: 'skill', add: runSkillAdd, sync: runSkillSync, file: '.harness/skills/x/SKILL.md', url: 'https://r.test/x/SKILL.md' },
  { kind: 'rule', add: runRuleAdd, sync: runRuleSync, file: '.harness/core/rules/x.md', url: 'https://r.test/x.md' },
])('$kind-sync: edições fora do CUSTOM', ({ add, sync, file, url }) => {
  let root: string
  let remote: string
  const out: string[] = []
  const read = (p = file) => readFile(join(root, p), 'utf-8')
  const write = (content: string) => writeFile(join(root, file), content)
  const backups = () => readdir(join(root, '.harness/.state/backups')).catch(() => [] as string[])
  const editRule = async () => write((await read()).replace('- um', '- minha edição'))

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harness-item-'))
    await mkdir(join(root, '.harness'), { recursive: true })
    await writeFile(join(root, '.harness/harness.config.json'), '{}')
    remote = body('1.0.0', 'um')
    out.length = 0
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    vi.spyOn(console, 'log').mockImplementation((...a) => { out.push(a.join(' ')) })
    vi.stubGlobal('fetch', async (requested: string) =>
      requested.endsWith('CHANGELOG.md') ? new Response('', { status: 404 }) : new Response(remote))
    await add([url])
  })

  afterEach(async () => {
    process.exitCode = 0
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  it('guarda cópia do que foi editado antes de substituir', async () => {
    await editRule()
    const edited = await read()
    remote = body('1.1.0', 'dois')
    await sync([])

    expect(await read()).toContain('- dois')
    const [stamp] = await backups()
    expect(await read(`.harness/.state/backups/${stamp}/${file}`)).toBe(edited)
    expect(out.join('\n')).toContain('cópia de segurança')
  })

  it('não cria cópia sem edição nem quando só o CUSTOM mudou, em syncs seguidos', async () => {
    await write((await read()) + custom('- minha regra'))
    remote = body('1.1.0', 'dois')
    await sync([])
    await write((await read()).replace('- minha regra', '- outra regra'))
    remote = body('1.2.0', 'três')
    await sync([])

    expect(await read()).toContain('- três')
    expect(await read()).toContain('- outra regra')
    expect(await backups()).toEqual([])
  })

  it('sem registro (instalação antiga ou clone novo) guarda cópia', async () => {
    await rm(join(root, '.harness/.state'), { recursive: true })
    remote = body('1.1.0', 'dois')
    await sync([])
    expect(await backups()).toHaveLength(1)
  })

  it('--dry-run avisa e não grava nada', async () => {
    await editRule()
    const edited = await read()
    remote = body('1.1.0', 'dois')
    await sync(['--dry-run'])

    expect(await read()).toBe(edited)
    expect(await backups()).toEqual([])
    expect(out.join('\n')).toContain('ganharia cópia de segurança')
  })
})
