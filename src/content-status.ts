import { readFile } from 'fs/promises'
import { resolve } from 'path'

/**
 * Conta entradas reais de um arquivo de conhecimento: ignora comentários e
 * blocos de código (os exemplos do modelo) e o que vem antes do primeiro `---`.
 */
export function countEntries(markdown: string): number {
  const text = markdown
    .replace(/\r\n/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
  const separator = text.match(/^---\s*$/m)
  const body = separator ? text.slice(separator.index! + separator[0].length) : text
  return body.match(/^#{2,3} /gm)?.length ?? 0
}

export const KNOWLEDGE_FILES = [
  { key: 'glossary', label: 'glossário', path: 'core/glossary.md' },
  { key: 'mistakes', label: 'armadilhas', path: 'memory/mistakes.md' },
  { key: 'decisions', label: 'decisões', path: 'memory/decisions.md' },
  { key: 'patterns', label: 'padrões', path: 'memory/patterns.md' },
] as const

type KnowledgeKey = (typeof KNOWLEDGE_FILES)[number]['key']

export async function knowledgeStatus(root: string): Promise<Record<KnowledgeKey, number>> {
  const entries = await Promise.all(KNOWLEDGE_FILES.map(async f => {
    const raw = await readFile(resolve(root, '.harness', f.path), 'utf-8').catch(() => '')
    return [f.key, countEntries(raw)] as const
  }))
  return Object.fromEntries(entries) as Record<KnowledgeKey, number>
}

/** Linha para o contexto; vazia enquanto o glossário só tem o modelo. */
export async function glossaryPointer(root: string): Promise<string> {
  const { glossary } = await knowledgeStatus(root)
  if (!glossary) return ''
  return `Glossário do projeto: \`.harness/core/glossary.md\` (${glossary} termos) — consulte antes de nomear.`
}
