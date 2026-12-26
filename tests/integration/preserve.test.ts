import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { cp } from 'fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { updateGitignore } from '../../src/gitignore.js'
import { BLOCK_END, BLOCK_START } from '../../src/safe-write.js'
import { runSync } from '../../src/sync.js'

const SCAFFOLD = join(dirname(fileURLToPath(import.meta.url)), '../../scaffold')

let root: string
const at = (...p: string[]) => join(root, ...p)
const read = (p: string) => readFile(at(p), 'utf-8')
const put = async (p: string, content: string) => {
  await mkdir(dirname(at(p)), { recursive: true })
  await writeFile(at(p), content)
}
const sync = (dryRun = false) => runSync({ dryRun, forceContext: false })

async function configure(mutate: (c: any) => void = () => {}) {
  const config = JSON.parse(await read('.harness/harness.config.json'))
  mutate(config)
  await put('.harness/harness.config.json', JSON.stringify(config, null, 2))
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-keep-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await cp(SCAFFOLD, at('.harness'), { recursive: true })
  await put('.harness/project-details.json', await read('.harness/project-details.example.json'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('sync em projeto que já tem arquivos próprios', () => {
  it('preserva CLAUDE.md, copilot, regra do Cursor e hooks.json', async () => {
    await configure(c => { c.tools.copilot.enabled = true })
    await put('CLAUDE.md', '# Minhas instruções\n\nnão apague\n')
    await put('.github/copilot-instructions.md', '# Meu copilot\n')
    await put('.cursor/rules/cmd-review.mdc', 'minha regra\n')
    await put('.cursor/hooks.json', JSON.stringify({
      version: 1, extra: true,
      hooks: { stop: [{ command: './meu.sh' }], antigo: [{ _harness: 'x', type: 'prompt' }] },
    }))

    await sync()
    await sync()

    const claude = await read('CLAUDE.md')
    expect(claude.startsWith('# Minhas instruções\n\nnão apague\n\n' + BLOCK_START)).toBe(true)
    expect(claude.split(BLOCK_START)).toHaveLength(2)
    expect((await read('.github/copilot-instructions.md')).startsWith('# Meu copilot\n')).toBe(true)
    expect(await read('.cursor/rules/cmd-review.mdc')).toBe('minha regra\n')
    const hooks = JSON.parse(await read('.cursor/hooks.json'))
    expect(hooks.extra).toBe(true)
    expect(hooks.hooks.stop[0]).toEqual({ command: './meu.sh' })
    expect(hooks.hooks.antigo).toBeUndefined()
  })

  it('não apaga um hooks.json inválido', async () => {
    await put('.cursor/hooks.json', '{ // comentário\n}')
    await sync()
    expect(await read('.cursor/hooks.json')).toBe('{ // comentário\n}')
  })

  it('cria a pasta de um context_file aninhado', async () => {
    await configure(c => { c.tools['claude-code'].context_file = 'docs/ai/harness.md' })
    await sync()
    expect(await read('docs/ai/harness.md')).toContain(BLOCK_END)
  })

  it('o segundo sync não grava nada e o dry-run não cria estado', async () => {
    await sync(true)
    await expect(stat(at('.harness/.state'))).rejects.toThrow()
    await expect(stat(at('CLAUDE.md'))).rejects.toThrow()
    await sync()
    const snapshot = async () => {
      const out: Record<string, number> = {}
      for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
        if (e.isFile()) {
          const p = join(e.parentPath, e.name)
          out[p] = (await stat(p)).mtimeMs
        }
      }
      return out
    }
    const before = await snapshot()
    await new Promise(r => setTimeout(r, 20))
    await sync()
    expect(await snapshot()).toEqual(before)
  })

  it('migra o CLAUDE.md antigo para o bloco sem duplicar', async () => {
    const old = '# CLAUDE.md — x\n\n> Gerado pelo harness sync. Não edite manualmente.\nvelho'
    await put('CLAUDE.md', old)
    await put('.harness/commands/generated/claude-code/CLAUDE.md', old)
    await sync()
    const claude = await read('CLAUDE.md')
    expect(claude.startsWith(BLOCK_START)).toBe(true)
    expect(claude).not.toContain('velho')
  })
})

describe('.gitignore', () => {
  it('cria o bloco uma vez, só acrescenta, e sync não cria bloco', async () => {
    await put('.gitignore', 'dist\n')
    expect(await updateGitignore(root, [], { create: false, dryRun: false })).toBe('skipped')
    await updateGitignore(root, [], { create: true, dryRun: false })
    expect(await updateGitignore(root, [], { create: true, dryRun: false })).toBe('unchanged')
    await updateGitignore(root, ['.cursor/rules/cmd-fix.mdc'], { create: false, dryRun: false })
    const text = await read('.gitignore')
    const lines = text.split('\n')
    expect(lines).toContain('.cursor/rules/cmd-fix.mdc')
    expect(lines).not.toContain('CLAUDE.md')
    expect(lines).not.toContain('.cursor/rules/')
    expect(lines.filter(l => l.startsWith('# >>> AI Harness'))).toHaveLength(1)
  })
})

describe('contexto gerado a partir do scaffold', () => {
  it('CLAUDE.md fica abaixo de 8 KB e o medidor inclui o arquivo', async () => {
    const out: string[] = []
    vi.mocked(console.log).mockImplementation((...a) => { out.push(a.join(' ')) })
    await sync()
    expect((await stat(at('CLAUDE.md'))).size).toBeLessThan(8 * 1024)
    expect(out.join('\n')).toMatch(/claude-code: \d+ \/ \d+ tokens — CLAUDE\.md/)
    expect((await readdir(at('.claude/commands/harness'))).sort()).toContain('update.md')
  })
})

describe('placeholders', () => {
  it('não sobram placeholders do projeto em nenhum arquivo gerado', async () => {
    await configure(c => { c.tools.copilot.enabled = true; delete c.skills })
    const details = JSON.parse(await read('.harness/project-details.json'))
    details.commands = { lint: '', test: '', typecheck: '', build: '', dev: '', custom: {} }
    await put('.harness/project-details.json', JSON.stringify(details))
    await put('.harness/hooks/pre-task.md', '# Pre\n{{commands.lint}} ${{ secrets.X }}\n')
    await sync()
    const generated = ['CLAUDE.md', '.github', '.cursor', '.claude', '.harness/commands/generated']
    let all = ''
    for (const entry of generated) {
      if ((await stat(at(entry))).isFile()) all += await read(entry)
      else {
        for (const e of await readdir(at(entry), { recursive: true, withFileTypes: true })) {
          if (e.isFile()) all += await readFile(join(e.parentPath, e.name), 'utf-8')
        }
      }
    }
    expect(all).not.toMatch(/\{\{\s*(commands|project)\./)
    expect(all).toContain('lint (não configurado)')
    expect(all).toContain('${{ secrets.X }}')
  })
})

describe('clone novo: gerados versionados, sem .harness/.state', () => {
  const GENERATED = [
    '.cursor/rules/harness-main.mdc',
    '.cursor/rules/cmd-review.mdc',
    '.claude/commands/harness/review.md',
    'CLAUDE.md',
  ]

  it('atualiza os arquivos gerados que ficaram defasados, com backup', async () => {
    await sync()
    const stale = Object.fromEntries(await Promise.all(GENERATED.map(async f => [f, await read(f)])))

    // quem clonou recebe os gerados antigos, a fonte já alterada e nenhum manifesto
    await rm(at('.harness/.state'), { recursive: true })
    await put('.harness/core/rules.md', (await read('.harness/core/rules.md')) + '\n- Regra nova do time\n')
    const review = '.harness/commands/shared/review.md'
    await put(review, (await read(review)).replace('## Steps', '## Steps\n\n0. Passo novo do time'))
    // e alguém ajustou um gerado à mão antes de versionar
    await put('.cursor/rules/cmd-review.mdc', stale['.cursor/rules/cmd-review.mdc'] + '\najuste manual\n')

    await sync()

    expect(await read('.cursor/rules/harness-main.mdc')).toContain('Regra nova do time')
    expect(await read('CLAUDE.md')).toContain('Regra nova do time')
    expect(await read('.cursor/rules/cmd-review.mdc')).toContain('Passo novo do time')
    expect(await read('.claude/commands/harness/review.md')).toContain('Passo novo do time')

    // nada foi sobrescrito sem cópia: o ajuste manual está no backup
    const [stamp] = await readdir(at('.harness/.state/backups'))
    const backup = (f: string) => read(`.harness/.state/backups/${stamp}/${f}`)
    expect(await backup('.cursor/rules/cmd-review.mdc')).toContain('ajuste manual')
    expect(await backup('.claude/commands/harness/review.md')).toBe(stale['.claude/commands/harness/review.md'])
    expect(await backup('.cursor/rules/harness-main.mdc')).toBe(stale['.cursor/rules/harness-main.mdc'])
  })

  it('gerado em dia é só adotado; arquivo da pessoa no mesmo lugar continua intocado', async () => {
    await sync()
    await rm(at('.harness/.state'), { recursive: true })
    await put('.cursor/rules/minha.mdc', '---\ndescription: minha\n---\n\nminha regra\n')
    await put('.claude/commands/harness/meu.md', 'meu comando\n')
    await put('.claude/commands/harness/review.md', 'reescrevi este comando do zero\n')

    await sync()

    expect(await read('.cursor/rules/minha.mdc')).toContain('minha regra')
    expect(await read('.claude/commands/harness/meu.md')).toBe('meu comando\n')
    expect(await read('.claude/commands/harness/review.md')).toBe('reescrevi este comando do zero\n')
    await expect(stat(at('.harness/.state/backups'))).rejects.toThrow()
    expect(JSON.parse(await read('.harness/.state/generated.json')).files)
      .toHaveProperty(['.cursor/rules/harness-main.mdc'])
  })
})
