import { readFile } from 'fs/promises'
import { relative, resolve } from 'path'
import { loadRegistry } from './registry.js'
import { countTokens } from './skill-minifier.js'
import type { HarnessConfig, HookMeta } from './types.js'

const HOOK_BUDGET_RATIO = 0.2
const CONTEXT_WARN_RATIO = 0.5

function harnessRoot() {
  return resolve(process.cwd(), '.harness')
}

export interface FileTokenUsage {
  path: string
  tokens: number
}

export interface ToolBudgetStatus {
  name: string
  contextTokensEst: number
  hookBudgetLimit: number
  hooksTokens: number
  hooksPct: number
  overBudget: boolean
}

export interface ToolContextUsage {
  name: string
  files: FileTokenUsage[]
  tokens: number
  limit: number
  overBudget: boolean
}

export interface ContextBudgetReport {
  /** Arquivos gerados que cada ferramenta lê em toda sessão. */
  context?: ToolContextUsage[]
  alwaysLoad: FileTokenUsage[]
  alwaysLoadTotal: number
  hooks: Array<FileTokenUsage & { name: string; alwaysLoad: boolean }>
  hooksTotal: number
  tools: ToolBudgetStatus[]
  anyOverBudget: boolean
}

async function readHarnessFileTokens(relativePath: string): Promise<FileTokenUsage> {
  const path = resolve(harnessRoot(), relativePath)
  const content = await readFile(path, 'utf-8').catch(() => '')
  return { path: relativePath, tokens: await countTokens(content) }
}

async function readHookTokens(hook: HookMeta): Promise<FileTokenUsage & { name: string; alwaysLoad: boolean }> {
  const relativePath = `hooks/${hook.file}`
  const usage = await readHarnessFileTokens(relativePath)
  return { ...usage, name: hook.name, alwaysLoad: hook.always_load }
}

/**
 * Measures token usage for always_load paths and all registered hooks,
 * compared to 20% of each enabled tool's context_tokens_est.
 */
export async function analyzeContextBudget(
  config: HarnessConfig,
  alwaysOn: Record<string, string[]> = {},
): Promise<ContextBudgetReport> {
  const registry = await loadRegistry()

  const alwaysLoad = await Promise.all(
    config.context_strategy.always_load.map(p => readHarnessFileTokens(p)),
  )
  const alwaysLoadTotal = alwaysLoad.reduce((s, f) => s + f.tokens, 0)

  const hooks = await Promise.all(registry.hooks.map(readHookTokens))
  const hooksTotal = hooks.reduce((s, h) => s + h.tokens, 0)

  const tools: ToolBudgetStatus[] = Object.entries(config.tools)
    .filter(([, t]) => t.enabled)
    .map(([name, tool]) => {
      const hookBudgetLimit = Math.floor(tool.context_tokens_est * HOOK_BUDGET_RATIO)
      const hooksPct = hookBudgetLimit > 0
        ? Math.round((hooksTotal / hookBudgetLimit) * 100)
        : 0
      return {
        name,
        contextTokensEst: tool.context_tokens_est,
        hookBudgetLimit,
        hooksTokens: hooksTotal,
        hooksPct,
        overBudget: hooksTotal > hookBudgetLimit,
      }
    })

  const context: ToolContextUsage[] = []
  for (const [name, paths] of Object.entries(alwaysOn)) {
    const files = await Promise.all(paths.map(async p => ({
      path: relative(process.cwd(), p),
      tokens: await countTokens(await readFile(p, 'utf-8').catch(() => '')),
    })))
    const tokens = files.reduce((s, f) => s + f.tokens, 0)
    const limit = Math.floor((config.tools[name]?.context_tokens_est ?? 0) * CONTEXT_WARN_RATIO)
    context.push({ name, files, tokens, limit, overBudget: limit > 0 && tokens > limit })
  }

  return {
    context,
    alwaysLoad,
    alwaysLoadTotal,
    hooks,
    hooksTotal,
    tools,
    anyOverBudget: tools.some(t => t.overBudget) || context.some(c => c.overBudget),
  }
}

export function formatContextBudgetReport(report: ContextBudgetReport): string {
  const lines: string[] = ['📊 Context budget\n']

  const context = report.context ?? []
  if (context.length) {
    lines.push('contexto carregado em toda sessão (arquivo gerado):')
    for (const c of context) {
      const icon = c.overBudget ? '⚠️ ' : '✅ '
      const paths = c.files.map(f => f.path).join(', ')
      lines.push(`  ${icon}${c.name}: ${c.tokens} / ${c.limit} tokens — ${paths}`)
    }
    lines.push('')
  }

  lines.push('always_load:')
  if (report.alwaysLoad.length === 0) {
    lines.push('  (nenhum arquivo configurado)')
  } else {
    for (const f of report.alwaysLoad) {
      lines.push(`  ${f.path.padEnd(28)} ${f.tokens.toLocaleString()} tokens`)
    }
    lines.push(`  ${'total'.padEnd(28)} ${report.alwaysLoadTotal.toLocaleString()} tokens`)
  }

  lines.push('\nhooks (todos registrados):')
  for (const h of report.hooks) {
    const tag = h.alwaysLoad ? 'always' : 'on-demand'
    lines.push(`  ${h.name.padEnd(16)} ${String(h.tokens).padStart(6)} tokens  (${tag})`)
  }
  lines.push(`  ${'total'.padEnd(16)} ${String(report.hooksTotal).padStart(6)} tokens`)

  lines.push('\nlimite de hooks (20% do context budget por tool ativa):')
  for (const t of report.tools) {
    const icon = t.overBudget ? '⚠️ ' : '✅ '
    lines.push(
      `  ${icon}${t.name}: ${t.hooksTokens} / ${t.hookBudgetLimit} tokens (${t.hooksPct}% de ${t.contextTokensEst})`,
    )
  }

  if (context.some(c => c.overBudget)) {
    lines.push('\n⚠️  O contexto gerado passa de 50% do context_tokens_est — enxugue regras, índices e hooks.')
  }

  if (report.tools.some(t => t.overBudget)) {
    lines.push(
      '\n⚠️  Hooks excedem 20% do budget em uma ou mais tools — considere enxugar hooks ou aumentar context_tokens_est. ' +
      'Para os hooks novos do scaffold: harness init --force (com backup).',
    )
  }

  return lines.join('\n')
}

export async function printContextBudgetWarnings(
  config: HarnessConfig,
  alwaysOn?: Record<string, string[]>,
): Promise<void> {
  const report = await analyzeContextBudget(config, alwaysOn)
  console.log(formatContextBudgetReport(report))
  if (report.anyOverBudget) console.log()
}
