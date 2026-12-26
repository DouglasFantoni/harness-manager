import { lstat, readdir, readFile } from 'fs/promises'
import { matter } from './frontmatter.js'
import { join, resolve } from 'path'
import { isInside, OutputWriter, toPosix } from './safe-write.js'

/** Skill que o projeto mantém na pasta de uma ferramenta, fora de `.harness/skills`. */
export interface ProjectSkill {
  name: string
  /** Caminho do SKILL.md, relativo à raiz do projeto, com `/`. */
  path: string
  description: string
}

export const DEFAULT_SKILL_FOLDERS = ['.claude/skills', '.cursor/skills', '.github/skills']

const MAX_DESCRIPTION = 140

function describe(raw: string): string {
  let text = ''
  try {
    const { data, content } = matter(raw)
    text = typeof data.description === 'string' ? data.description : ''
    // sem frontmatter: primeira linha de texto que não é título
    text ||= content.split(/\r?\n/).find(l => l.trim() && !/^\s*(#|---|```|<!--)/.test(l)) ?? ''
  } catch {
    // frontmatter inválido: a skill é listada sem descrição
  }
  text = text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1).trimEnd()}…` : text
}

/**
 * Lista as skills do próprio projeto nas pastas das ferramentas, para que o
 * índice do harness (e comandos como `/harness:review`) as enxergue.
 * Só leitura: nada é movido, copiado ou alterado.
 *
 * Ficam de fora: links (são as skills do harness entregues à ferramenta),
 * cópias que o harness gerou, pastas `_*` e nomes que já existem no harness.
 */
export async function discoverProjectSkills(opts: {
  projectRoot: string
  /** Pastas a examinar, relativas à raiz. */
  folders: string[]
  /** Fonte das skills do harness, relativa à raiz. */
  source: string
  harnessSkills: string[]
  writer: OutputWriter
}): Promise<ProjectSkill[]> {
  const { projectRoot, writer } = opts
  const sourceAbs = resolve(projectRoot, opts.source)
  const taken = new Set(opts.harnessSkills)
  const found: ProjectSkill[] = []

  for (const folder of [...new Set(opts.folders.map(f => toPosix(f).replace(/\/+$/, '')))]) {
    const dir = resolve(projectRoot, folder)
    if (isInside(sourceAbs, dir) || isInside(dir, sourceAbs)) continue

    // link da pasta inteira (formato antigo): o conteúdo é a fonte do harness
    const st = await lstat(dir).catch(() => null)
    if (!st?.isDirectory()) continue

    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || /^[_.]/.test(e.name) || taken.has(e.name)) continue
      const skillDir = join(dir, e.name)
      if (writer.ownedUnder(skillDir).length > 0) continue // cópia gerada pelo harness

      const raw = await readFile(join(skillDir, 'SKILL.md'), 'utf-8').catch(() => null)
      if (raw === null) continue

      taken.add(e.name) // a mesma skill em duas ferramentas entra uma vez
      found.push({ name: e.name, path: `${folder}/${e.name}/SKILL.md`, description: describe(raw) })
    }
  }

  return found.sort((a, b) => a.name.localeCompare(b.name))
}
