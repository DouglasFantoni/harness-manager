import { relative } from 'path'
import { ClaudeCodeAdapter } from './adapters/claude-code.js'
import { CopilotAdapter } from './adapters/copilot.js'
import { CursorAdapter } from './adapters/cursor.js'
import { autoRegister } from './auto-register.js'
import { loadConfig } from './config.js'
import { printContextBudgetWarnings } from './context-budget.js'
import { generateContext } from './context-gen.js'
import { legacyIgnoreWarnings, updateGitignore } from './gitignore.js'
import { generateIndexFiles } from './index-generator.js'
import { loadRegistry } from './registry.js'
import { resetWarnings } from './resolver.js'
import { OutputWriter, WriteResult, WriteStatus } from './safe-write.js'
import { generateSkillMinFiles } from './skill-minifier.js'
import { linkSkills } from './skills-link.js'
import type { SyncFlags } from './types.js'

const ADAPTERS = {
  'claude-code': ClaudeCodeAdapter,
  cursor: CursorAdapter,
  copilot: CopilotAdapter,
} as const

type ToolName = keyof typeof ADAPTERS

const DRY_RUN_LABELS: Record<WriteStatus, string> = {
  created: '[criar] ',
  updated: '[atualizar] ',
  removed: '[remover] ',
  conflict: '[conflito] ',
  unchanged: '',
}

function printResultsSummary(results: WriteResult[], dryRun: boolean): void {
  const rel = (p: string) => relative(process.cwd(), p)
  const conflicts = results.filter(r => r.status === 'conflict')
  const backups = results.filter(r => r.backup)
  if (conflicts.length) {
    console.log('⚠️  Não alterados:')
    conflicts.forEach(r => console.log(`   ${rel(r.path)}: ${r.reason}`))
    console.log()
  }
  if (backups.length) {
    console.log(dryRun ? '💾 Ganhariam cópia de segurança:' : '💾 Cópias de segurança:')
    backups.forEach(r =>
      console.log(dryRun ? `   ${rel(r.path)}` : `   ${rel(r.path)} → ${rel(r.backup!)}`))
    console.log()
  }
}

export async function runSync(flags: SyncFlags): Promise<void> {
  console.log('🔄 harness sync\n')
  resetWarnings()

  if (flags.dryRun) {
    console.log('ℹ️  Modo --dry-run: nenhum arquivo será escrito\n')
  }

  const { config, project } = await loadConfig()

  const writer = await OutputWriter.open(process.cwd(), { dryRun: flags.dryRun })
  try {

  const contextUpdated = await generateContext(project, flags.forceContext, writer)
  if (contextUpdated) {
    console.log(`📄 core/context.md ${flags.dryRun ? 'seria atualizado' : 'atualizado'}\n`)
  }

  // Gera SKILL.min.md e reporta métricas de tokens
  if (!flags.dryRun) {
    const minResults = await generateSkillMinFiles()
    const changed = minResults.filter(r => r.changed)
    if (changed.length > 0) {
      const totalBefore = changed.reduce((s, r) => s + r.tokensBefore, 0)
      const totalAfter  = changed.reduce((s, r) => s + r.tokensAfter, 0)
      const pct = Math.round((1 - totalAfter / totalBefore) * 100)
      console.log(`⚡ ${changed.length} skill(s) minificada(s) — ${totalBefore} → ${totalAfter} tokens (-${pct}%)\n`)
    }
  }

  // Skills link — symlink (Linux/Mac/WSL) ou copy (Windows nativo)
  if (config.skills) {
    const linkResults = await linkSkills({
      projectRoot: process.cwd(),
      source: config.skills.source,
      targets: config.skills.targets,
      dryRun: flags.dryRun,
    })

    const icon = flags.dryRun ? '🔍' : '🔗'
    const strategyLabel = linkResults[0]?.strategy ?? 'symlink'
    console.log(`${icon} skills (${strategyLabel}):`)
    for (const r of linkResults) {
      const targetRel = relative(process.cwd(), r.target)
      if (flags.dryRun) {
        console.log(`   → ${targetRel} (dry-run)`)
      } else {
        const actionLabel = r.action === 'replaced' ? 'atualizado' : 'criado'
        console.log(`   → ${targetRel} [${actionLabel}]`)
      }
    }
    console.log()
  }

  const registry = await loadRegistry()

  // Auto-registra itens locais não catalogados nos JSONs
  const registered = await autoRegister(
    registry.skills,
    registry.commands,
    registry.hooks,
    flags.dryRun,
  )

  if (registered.skills.length > 0) {
    registered.skills.forEach(s =>
      console.log(`🆕 skill detectada e registrada: ${s.name} (${s.domain})`)
    )
    // Atualiza o registry em memória para incluir as novas skills
    registry.skills.push(...registered.skills)
    console.log()
  }
  if (registered.hooks.length > 0) {
    registered.hooks.forEach(h =>
      console.log(`🆕 hook detectado e registrado: ${h.name}`)
    )
    registry.hooks.push(...registered.hooks)
    console.log()
  }
  if (registered.rules.length > 0) {
    registered.rules.forEach(r =>
      console.log(`🆕 rule pack detectado: ${r} (meta injetado)`)
    )
    console.log()
  }

  // Gera _index.md legíveis para a IA a partir dos JSONs
  const indexFiles = await generateIndexFiles(
    registry.skills,
    registry.commands,
    registry.hooks,
    flags.dryRun,
    writer,
  )
  if (indexFiles.length > 0) {
    const verb = flags.dryRun ? 'seria atualizado' : 'atualizado'
    indexFiles.forEach(f => console.log(`📋 ${relative(process.cwd(), f)} ${verb}`))
    console.log()
  }

  const toolEntries = Object.entries(config.tools).filter(([name, tool]) => {
    if (!tool.enabled) return false
    if (flags.only && name !== flags.only) return false
    return true
  })

  const skipped = Object.entries(config.tools).filter(([, t]) => !t.enabled)

  // When skills.targets is configured, the CursorAdapter should skip its
  // legacy mirrorHarnessAgentSkills step (skills are already linked above).
  const skillsLinkActive = !!config.skills

  const ruleFiles: string[] = []

  for (const [toolName, toolConfig] of toolEntries) {
    const AdapterClass = ADAPTERS[toolName as ToolName]

    if (!AdapterClass) {
      console.warn(`⚠️  Adapter não implementado para: ${toolName}`)
      continue
    }

    const adapter = toolName === 'cursor'
      ? new CursorAdapter(toolConfig, project, registry, { skipSkillsMirror: skillsLinkActive })
      : new AdapterClass(toolConfig, project, registry)

    const result = await adapter.generate(flags.dryRun, writer)
    ruleFiles.push(...result.files.filter(f => f.endsWith('.mdc')))

    const icon = flags.dryRun ? '🔍' : '✅'
    console.log(`${icon} ${toolName}:`)
    // B10 — usa path.relative() ao invés de string replace com separador hardcoded
    const status = new Map((result.results ?? []).map(r => [r.path, r.status]))
    result.files.forEach(f => {
      const label = flags.dryRun ? DRY_RUN_LABELS[status.get(f) ?? 'unchanged'] : ''
      console.log(`   → ${label}${relative(process.cwd(), f)}`)
    })
    console.log()
  }

  for (const [toolName] of skipped) {
    if (!flags.only) {
      console.log(`⏭️  ${toolName}: desabilitado em harness.config.json`)
    }
  }

  await updateGitignore(
    process.cwd(),
    ruleFiles.map(f => relative(process.cwd(), f)),
    { create: false, dryRun: flags.dryRun },
  )
  const hidden = await legacyIgnoreWarnings(process.cwd(), writer)
  if (hidden.length) {
    console.log('⚠️  O .gitignore antigo esconde do git conteúdo seu. Remova as linhas:')
    hidden.forEach(line => console.log(`   ${line}`))
    console.log()
  }

  printResultsSummary(writer.results, flags.dryRun)

  if (!flags.dryRun) {
    await printContextBudgetWarnings(config)
  }

  } finally {
    await writer.save()
  }

  console.log('\n✨ harness sync concluído')
}
