import { matter } from './frontmatter.js'

/**
 * Frontmatter `name`/`description` de um SKILL.md: é o que as ferramentas leem
 * para escolher a skill. É opcional: skills antigas, sem ele, continuam valendo.
 */

const BLOCK = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/
// a primeira linha útil precisa ser uma chave: um `---` de separador não abre frontmatter
const FIRST_KEY = /^---[ \t]*\r?\n(?:#.*\r?\n)*[\p{L}\p{N}_."'-]+[ \t]*:(\s)/u

/** O Windows costuma salvar com BOM, que esconderia o `---` inicial. */
const withoutBom = (content: string) => content.replace(/^\uFEFF/, '')

export function frontmatterBlock(content: string): string {
  const text = withoutBom(content)
  return FIRST_KEY.test(text) ? text.match(BLOCK)?.[0] ?? '' : ''
}

/** Campos e corpo. Sem frontmatter, ou com YAML inválido, o conteúdo volta inteiro. */
export function splitFrontmatter(content: string): { data: Record<string, unknown>; body: string } {
  if (!frontmatterBlock(content)) return { data: {}, body: content }
  try {
    const parsed = matter(content)
    return { data: parsed.data, body: parsed.content }
  } catch {
    return { data: {}, body: content }
  }
}

/** As ferramentas exigem `name` igual ao nome da pasta. Sem o campo, nada muda. */
export function renameInFrontmatter(content: string, name: string): string {
  const text = withoutBom(content)
  const block = frontmatterBlock(text)
  const current = splitFrontmatter(text).data.name
  if (current === undefined || current === name) return content
  return block.replace(/^name:.*?(?=\r?$)/m, () => `name: ${name}`) + text.slice(block.length)
}

/** Leva o frontmatter local para uma versão remota que não tem nenhum. */
export function keepLocalFrontmatter(remote: string, local: string): string {
  return frontmatterBlock(remote) ? remote : frontmatterBlock(local) + remote
}
