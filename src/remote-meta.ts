import { matter } from './frontmatter.js'
import { relative } from 'path'
import { toPosix, type OutputWriter, type WriteResult } from './safe-write.js'

export const CUSTOM_START = '<!-- HARNESS:CUSTOM:START -->'
export const CUSTOM_END = '<!-- HARNESS:CUSTOM:END -->'

/** Meta (`## Meta` em YAML) de skills e rule packs, inclusive os da registry. */
export interface LocalMeta {
  source?: string
  version?: string
  synced_at?: string
  sync?: boolean
  registry_ref?: string
}

const META_KEYS = ['domain', 'weight', 'category', 'source', 'sync', 'synced_at', 'registry_ref']
const LOCAL_KEYS = ['source', 'sync', 'synced_at', 'registry_ref']

export interface MetaFence {
  /** Posição do miolo YAML no conteúdo. */
  start: number
  end: number
  yaml: string
}

function toFence(match: RegExpMatchArray): MetaFence {
  const yaml = match[1]
  const start = match.index! + match[0].indexOf('\n', match[0].indexOf('```yaml')) + 1
  return { start, end: start + yaml.length, yaml }
}

/**
 * O bloco de Meta: a cerca yaml logo abaixo de `## Meta` ou, sem o título, a
 * primeira com duas chaves conhecidas. Um exemplo YAML qualquer não conta.
 */
export function findMetaFence(content: string): MetaFence | null {
  const titled = content.match(/^## Meta[ \t]*\r?\n(?:[ \t]*\r?\n)*```yaml[ \t]*\r?\n([\s\S]*?)^```/m)
  if (titled) return toFence(titled)

  for (const match of content.matchAll(/^```yaml[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)) {
    const keys = META_KEYS.filter(k => new RegExp(`^${k}:`, 'm').test(match[1]))
    if (keys.length >= 2) return toFence(match)
  }
  return null
}

function yamlValue(yaml: string, key: string): string | undefined {
  const match = yaml.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))
  return match?.[1].trim().replace(/['"]/g, '') || undefined
}

export function extractMeta(content: string): LocalMeta {
  const fence = findMetaFence(content)
  if (!fence) return {}
  const sync = yamlValue(fence.yaml, 'sync')
  return {
    source: yamlValue(fence.yaml, 'source'),
    version: yamlValue(fence.yaml, 'version'),
    synced_at: yamlValue(fence.yaml, 'synced_at'),
    registry_ref: yamlValue(fence.yaml, 'registry_ref'),
    ...(sync === undefined ? {} : { sync: sync !== 'false' }),
  }
}

/** Versão declarada no Meta ou no frontmatter (nunca no corpo do texto). */
export function extractVersion(content: string): string | null {
  const version = extractMeta(content).version
  if (version) return version
  try {
    const data = matter(content).data as { version?: unknown }
    return data.version === undefined ? null : String(data.version)
  } catch {
    return null
  }
}

/**
 * Injeta ou atualiza os campos locais no Meta, criando o bloco se não houver.
 * `version`, `domain`, `weight` etc. continuam vindo do remoto.
 */
export function injectLocalMeta(content: string, local: LocalMeta): string {
  const fields = [
    local.source && `source: "${local.source}"`,
    local.registry_ref && `registry_ref: "${local.registry_ref}"`,
    local.synced_at && `synced_at: "${local.synced_at}"`,
    `sync: ${local.sync ?? true}`,
  ].filter(Boolean) as string[]

  const fence = findMetaFence(content)
  if (fence) {
    const lines = fence.yaml
      .split(/\r?\n/)
      .filter(l => l.trim() && !LOCAL_KEYS.includes(l.split(':')[0].trim()))
      .map(l => (l.startsWith('version:') && local.version ? `version: "${local.version}"` : l))
    // concatenação por posição: `$` no texto não é interpretado
    return content.slice(0, fence.start) + [...lines, ...fields].join('\n') + '\n' + content.slice(fence.end)
  }

  const yaml = [...(local.version ? [`version: "${local.version}"`] : []), ...fields].join('\n')
  const block = `## Meta\n\n\`\`\`yaml\n${yaml}\n\`\`\`\n`

  const frontmatter = content.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/)?.[0] ?? ''
  const title = content.slice(frontmatter.length).match(/^# .*(\r?\n|$)/m)
  const at = title ? frontmatter.length + title.index! + title[0].length : frontmatter.length
  const head = content.slice(0, at)
  const gap = head === '' || head.endsWith('\n\n') ? '' : head.endsWith('\n') ? '\n' : '\n\n'
  return `${head}${gap}${block}\n${content.slice(at).replace(/^(\r?\n)+/, '')}`
}

/** Igual a menos da data de sincronização e do fim de linha. */
export function sameIgnoringSyncDate(a: string, b: string): boolean {
  const clean = (s: string) =>
    s.replace(/\r\n/g, '\n').replace(/^synced_at:.*\n/m, '').trimEnd()
  return clean(a) === clean(b)
}

/** O que o sync substitui: tudo menos a seção CUSTOM e a data de sincronização. */
function replaceablePart(content: string): string {
  let text = content.replace(/\r\n/g, '\n')
  const start = text.indexOf(CUSTOM_START)
  const end = text.indexOf(CUSTOM_END)
  if (start !== -1 && end > start) {
    const head = text.slice(0, start).replace(/(^|\n)## Customizações do projeto[ \t]*\n\s*$/, '$1')
    text = head + text.slice(end + CUSTOM_END.length)
  }
  return text.replace(/^synced_at:.*\n/m, '').trimEnd()
}

/**
 * Grava uma skill ou rule pack remoto. Editado fora do CUSTOM desde a última
 * gravação (ou sem registro dela) ganha cópia de segurança antes.
 */
export function writeRemoteItem(out: OutputWriter, path: string, content: string): Promise<WriteResult> {
  return out.writeFile(path, content, { isLegacy: () => true, fingerprint: replaceablePart })
}

export function backupNotice(backup: string, dryRun: boolean): string {
  const where = toPosix(relative(process.cwd(), backup))
  return dryRun
    ? `   💾 ganharia cópia de segurança (edição fora do CUSTOM ou sem registro): ${where}`
    : `   💾 cópia de segurança do anterior (edição fora do CUSTOM ou sem registro): ${where}`
}
