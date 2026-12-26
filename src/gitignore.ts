import { lstat, readdir, readFile } from 'fs/promises'
import { resolve } from 'path'
import { BLOCK_END, OutputWriter, toPosix } from './safe-write.js'
import { safeWrite } from './safe-write.js'

export const IGNORE_START = '# >>> AI Harness (gerado; não edite este bloco)'
export const IGNORE_END = '# <<< AI Harness'

const LEGACY_HEADER = '# AI Harness — gerado pelo sync'

export const FIXED_IGNORE_ENTRIES = [
  '.harness/.state/',
  '.harness/skills/**/SKILL.min.md',
  '.harness/skills/_index.md',
  '.harness/commands/_index.md',
  '.harness/hooks/_index.md',
  '.harness/commands/generated/',
  '.harness/evolution/traces/.recording',
  '.harness/evolution/proposed/*',
  '!.harness/evolution/proposed/.gitkeep',
  '.claude/commands/harness/',
]

/**
 * Acrescenta ao bloco do harness no .gitignore as linhas que faltam.
 * Nunca remove linhas. Sem `create`, só atualiza um bloco que já existe.
 */
export async function updateGitignore(
  root: string,
  extra: string[],
  opts: { create: boolean; dryRun: boolean },
): Promise<'created' | 'updated' | 'unchanged' | 'skipped'> {
  const path = resolve(root, '.gitignore')
  let current = ''
  try {
    current = await readFile(path, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }

  const eol = current.includes('\r\n') ? '\r\n' : '\n'
  const lines = current.split(/\r?\n/)
  const start = lines.indexOf(IGNORE_START)
  const end = lines.indexOf(IGNORE_END, start + 1)
  const wanted = [...new Set([...FIXED_IGNORE_ENTRIES, ...extra.map(toPosix)])]

  if (start === -1 || end === -1) {
    // marcador sem par: não mexer
    // instalação antiga atualizada só com `sync` também ganha o bloco
    const upgrade = lines.includes(LEGACY_HEADER)
    if ((!opts.create && !upgrade) || start !== -1) return 'skipped'
    const block = [IGNORE_START, ...wanted, IGNORE_END].join(eol) + eol
    const gap = current === '' ? '' : current.endsWith('\n') ? eol : eol + eol
    if (!opts.dryRun) await safeWrite(path, current + gap + block, { root })
    return current === '' ? 'created' : 'updated'
  }

  const present = new Set(lines.slice(start + 1, end))
  const missing = wanted.filter(l => !present.has(l))
  if (!missing.length) return 'unchanged'
  lines.splice(end, 0, ...missing)
  if (!opts.dryRun) await safeWrite(path, lines.join(eol), { root })
  return 'updated'
}

/**
 * Versões antigas ignoravam CLAUDE.md, .cursor/rules/ e as pastas de skills
 * inteiras. Se há conteúdo da pessoa nesses lugares, ele está fora do git:
 * avisa quais linhas remover (não edita o bloco antigo).
 */
export async function legacyIgnoreWarnings(root: string, writer: OutputWriter): Promise<string[]> {
  let current: string
  try {
    current = await readFile(resolve(root, '.gitignore'), 'utf-8')
  } catch {
    return []
  }
  const lines = current.split(/\r?\n/).map(l => l.trim())
  if (!lines.includes(LEGACY_HEADER)) return []

  const risky: string[] = []

  if (lines.includes('CLAUDE.md')) {
    const text = await readFile(resolve(root, 'CLAUDE.md'), 'utf-8').catch(() => null)
    const end = text?.indexOf(BLOCK_END) ?? -1
    const generatedOnly =
      text === null ||
      (end !== -1 &&
        !text.slice(0, text.indexOf('<!-- HARNESS:GENERATED:START')).trim() &&
        !text.slice(end + BLOCK_END.length).trim())
    if (!generatedOnly) risky.push('CLAUDE.md')
  }

  if (lines.includes('.cursor/rules/')) {
    const dir = resolve(root, '.cursor/rules')
    const names = await readdir(dir).catch(() => [] as string[])
    if (names.some(n => !writer.isOwned(resolve(dir, n)))) risky.push('.cursor/rules/')
  }

  for (const target of ['.claude/skills', '.cursor/skills', '.github/skills']) {
    if (!lines.includes(target)) continue
    const dir = resolve(root, target)
    // link antigo de pasta inteira: o conteúdo é do harness
    if ((await lstat(dir).catch(() => null))?.isSymbolicLink()) continue
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    // pasta real do próprio projeto (link antigo de pasta inteira não lista como tal)
    const mine = entries.some(
      e => e.isDirectory() && !e.name.startsWith('_') &&
        writer.ownedUnder(resolve(dir, e.name)).length === 0,
    )
    if (mine) risky.push(target)
  }

  return risky
}
