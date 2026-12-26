import { readFile, writeFile, readdir, access } from 'fs/promises'
import { matter } from './frontmatter.js'
import { resolve } from 'path'
import { findMetaFence } from './remote-meta.js'
import type { SkillMeta, CommandMeta, HookMeta } from './types.js'
import { safeWrite } from './safe-write.js'

function harnessRoot() { return resolve(process.cwd(), '.harness') }

export interface AutoRegisterResult {
  skills: SkillMeta[]
  rules: string[]    // sempre vazio: rule packs não são mais alterados
  hooks: HookMeta[]
}

/**
 * Detecta itens locais não catalogados e atualiza os JSONs.
 * Chamado pelo sync antes de gerar os adapters.
 *
 * Nunca sobrescreve entradas existentes — apenas adiciona novas.
 * Itens locais sempre recebem sync: false e source: null.
 */
export async function autoRegister(
  currentSkills: SkillMeta[],
  currentCommands: CommandMeta[],
  currentHooks: HookMeta[],
  dryRun = false,
): Promise<AutoRegisterResult> {
  const [newSkills, newHooks] = await Promise.all([
    discoverSkills(currentSkills, dryRun),
    discoverHooks(currentHooks, dryRun),
  ])

  return { skills: newSkills, rules: [], hooks: newHooks }
}

// ─── Skills ───────────────────────────────────────────────────────────────────

async function discoverSkills(current: SkillMeta[], dryRun: boolean): Promise<SkillMeta[]> {
  const skillsDir = resolve(harnessRoot(), 'skills')
  const knownNames = new Set(current.map(s => s.name))
  const newSkills: SkillMeta[] = []

  let entries: string[] = []
  try {
    const dirs = await readdir(skillsDir, { withFileTypes: true })
    entries = dirs
      .filter(d => d.isDirectory() && !d.name.startsWith('_'))
      .map(d => d.name)
  } catch {
    return []
  }

  for (const name of entries) {
    if (knownNames.has(name)) continue

    const skillPath = resolve(skillsDir, name, 'SKILL.md')
    if (!(await fileExists(skillPath))) continue

    const raw = await readFile(skillPath, 'utf-8')
    const meta = extractSkillMeta(raw, name)

    newSkills.push(meta)
  }

  if (newSkills.length > 0 && !dryRun) {
    const jsonPath = resolve(harnessRoot(), 'skills/index.json')
    const existing = await readJsonFile<{ skills: SkillMeta[] }>(jsonPath, { skills: [...current] })
    existing.skills.push(...newSkills)
    await safeWrite(jsonPath, JSON.stringify(existing, null, 2) + '\n')
  }

  return newSkills
}

// ─── Hooks ────────────────────────────────────────────────────────────────────

async function discoverHooks(current: HookMeta[], dryRun: boolean): Promise<HookMeta[]> {
  const hooksDir = resolve(harnessRoot(), 'hooks')
  const knownNames = new Set(current.map(h => h.name))
  const newHooks: HookMeta[] = []

  let entries: string[] = []
  try {
    const files = await readdir(hooksDir, { withFileTypes: true })
    entries = files
      .filter(f => f.isFile() && f.name.endsWith('.md') && !f.name.startsWith('_'))
      .map(f => f.name.replace('.md', ''))
  } catch {
    return []
  }

  for (const name of entries) {
    if (knownNames.has(name)) continue

    const hookPath = resolve(hooksDir, `${name}.md`)
    const raw = await readFile(hookPath, 'utf-8').catch(() => null)
    if (!raw) continue

    const hook: HookMeta = {
      name,
      file: `${name}.md`,
      triggers: inferHookTrigger(name),
      blocks: inferHookBlocks(name),
      weight: inferHookWeight(raw),
      always_load: false,
    }

    newHooks.push(hook)
  }

  if (newHooks.length > 0 && !dryRun) {
    const jsonPath = resolve(harnessRoot(), 'hooks/index.json')
    const existing = await readJsonFile<{ hooks: HookMeta[] }>(jsonPath, { hooks: [...current] })
    existing.hooks.push(...newHooks)
    await safeWrite(jsonPath, JSON.stringify(existing, null, 2) + '\n')
  }

  return newHooks
}

// ─── Extração de Meta de Skills ───────────────────────────────────────────────

/** Lê o Meta (ou o frontmatter) sem alterar o SKILL.md. */
function extractSkillMeta(content: string, name: string): SkillMeta {
  let description: string | undefined
  try {
    const value = matter(content).data.description
    if (typeof value === 'string') description = value
  } catch {
    // frontmatter inválido: segue sem descrição
  }

  const yaml = findMetaFence(content)?.yaml ?? ''

  return {
    name,
    domain:          extractYamlString(yaml, 'domain') ?? '',
    weight:          extractYamlNumber(yaml, 'weight') ?? 500,
    description:     extractYamlString(yaml, 'description') ?? description,
    exposes_command: extractYamlArray(yaml, 'exposes_command'),
    required_by:     extractYamlArray(yaml, 'required_by'),
    load_with:       extractYamlArray(yaml, 'load_with'),
    conflicts_with:  extractYamlArray(yaml, 'conflicts_with'),
    globs:           extractYamlArray(yaml, 'globs'),
    source:          null,   // sempre null para skills locais
    sync:            false,  // sempre false — é local
  }
}

// ─── Inferência de Hook ───────────────────────────────────────────────────────

function inferHookTrigger(name: string): string {
  const triggers: Record<string, string> = {
    'pre-task':      'Início de qualquer task',
    'post-task':     'Conclusão de qualquer task',
    'on-error':      'Qualquer falha ou exceção',
    'on-ambiguity':  'Input incerto ou conflitante',
    'on-skill-load': 'Antes de carregar qualquer skill',
    'on-command':    'Antes de executar slash command',
  }
  return triggers[name] ?? `Ao detectar: ${name.replace(/^on-/, '').replace(/-/g, ' ')}`
}

function inferHookBlocks(name: string): boolean {
  return ['pre-task', 'on-error', 'on-ambiguity', 'on-command'].includes(name)
}

function inferHookWeight(content: string): number {
  // Estima peso pelo tamanho do arquivo (~1.3 tokens por palavra)
  const words = content.split(/\s+/).length
  return Math.round(words * 1.3 / 10) * 10 // arredonda para dezena
}

// ─── Helpers YAML ─────────────────────────────────────────────────────────────

function extractYamlString(yaml: string, key: string): string | null {
  const match = yaml.match(new RegExp(`${key}:\\s*["']?([^"'\\n\\[\\]]+)["']?`))
  return match?.[1]?.trim() ?? null
}

function extractYamlNumber(yaml: string, key: string): number | null {
  const match = yaml.match(new RegExp(`${key}:\\s*~?(\\d+)`))
  return match ? parseInt(match[1]) : null
}

function extractYamlArray(yaml: string, key: string): string[] {
  const match = yaml.match(new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`))
  if (!match || !match[1].trim()) return []
  return match[1]
    .split(',')
    .map(s => s.trim().replace(/['"]/g, ''))
    .filter(Boolean)
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Só arquivo ausente usa o padrão: JSON inválido seria regravado só com os itens novos. */
async function readJsonFile<T>(path: string, fallback: T): Promise<T> {
  let raw: string
  try {
    raw = await readFile(path, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw err
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    throw new Error(`JSON inválido: ${path}`)
  }
}

async function fileExists(path: string): Promise<boolean> {
  try { await access(path); return true } catch { return false }
}
