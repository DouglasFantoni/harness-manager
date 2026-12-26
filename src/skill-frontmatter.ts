import matter from 'gray-matter'

/**
 * Frontmatter `name`/`description` de um SKILL.md: é o que as ferramentas leem
 * para escolher a skill. É opcional: skills antigas, sem ele, continuam valendo.
 */

const BLOCK = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/

export function frontmatterBlock(content: string): string {
  return content.match(BLOCK)?.[0] ?? ''
}

/** Campos e corpo. Sem frontmatter, ou com YAML inválido, o conteúdo volta inteiro. */
export function splitFrontmatter(content: string): { data: Record<string, unknown>; body: string } {
  if (!frontmatterBlock(content)) return { data: {}, body: content }
  try {
    // o objeto de opções desliga o cache do gray-matter, que esconde o erro de YAML
    const parsed = matter(content, {})
    return { data: parsed.data, body: parsed.content }
  } catch {
    return { data: {}, body: content }
  }
}

/** As ferramentas exigem `name` igual ao nome da pasta. Sem o campo, nada muda. */
export function renameInFrontmatter(content: string, name: string): string {
  const block = frontmatterBlock(content)
  const current = splitFrontmatter(content).data.name
  if (current === undefined || current === name) return content
  return block.replace(/^name:.*?(?=\r?$)/m, () => `name: ${name}`) + content.slice(block.length)
}

/** Leva o frontmatter local para uma versão remota que não tem nenhum. */
export function keepLocalFrontmatter(remote: string, local: string): string {
  return frontmatterBlock(remote) ? remote : frontmatterBlock(local) + remote
}
