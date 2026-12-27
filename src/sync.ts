import { readFile } from 'fs/promises'
import { relative, resolve } from 'path'
import { ClaudeCodeAdapter } from './adapters/claude-code.js'
import { CopilotAdapter } from './adapters/copilot.js'
import { CursorAdapter } from './adapters/cursor.js'
import { autoRegister } from './auto-register.js'
import { loadConfig } from './config.js'
import { KNOWLEDGE_FILES, knowledgeStatus } from './content-status.js'
import { printContextBudgetWarnings } from './context-budget.js'
import { generateContext } from './context-gen.js'
import { findExternalSources } from './external-links.js'
import { legacyIgnoreWarnings, updateGitignore } from './gitignore.js'
import { generateIndexFiles } from './index-generator.js'
import { DEFAULT_SKILL_FOLDERS, discoverProjectSkills } from './project-skills.js'
import { buildSkillGlobs, loadRegistry } from './registry.js'
import { warnThirdPartyHarnessDep } from './package-check.js'
import { missingPlaceholders, resetWarnings } from './resolver.js'
import { OutputWriter, WriteResult, WriteStatus } from './safe-write.js'
import { countTokens, generateSkillMinFiles } from './skill-minifier.js'
import { linkIgnoreEntries, linkSkills, printLinkResults, type SkillsLinkResult } from './skills-link.js'
import type { HarnessConfig, SyncFlags } from './types.js'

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

/** --only errado falha antes de gravar: sair com 0 esconderia o erro no CI. */
function assertValidOnly(only: string, config: HarnessConfig): void {
  const valid = Object.keys(ADAPTERS)
  if (!valid.includes(only)) {
    throw new Error(`--only "${only}" desconhecido (válidos: ${valid.join(', ')})`)
  }
  if (!config.tools[only]?.enabled) {
    throw new Error(`--only "${only}": habilite em harness.config.json → tools.${only}.enabled`)
  }
}

/** O que o sync fez (ou faria, em dry-run). Usado pelo `harness doctor`. */
export interface SyncReport {
  results: WriteResult[]
  links: SkillsLinkResult[]
  /** Skills e hooks locais que ainda não estavam no index.json. */
  registered: string[]
  /** Arquivos gerados que cada ferramenta lê em toda sessão. */
  alwaysOn: Record<string, string[]>
  missingPlaceholders: string[]
  /** Linhas do .gitignore antigo que escondem conteúdo da pessoa. */
  hiddenByGitignore: string[]
  /** O bloco do harness no .gitignore precisa de linhas novas (ou foi atualizado). */
  gitignoreOutdated: boolean
}

export async function runSync(flags: SyncFlags): Promise<void> {
  await syncWithReport(flags)
}

export async function syncWithReport(flags: SyncFlags): Promise<SyncReport> {
  console.log('🔄 harness sync\n')
  resetWarnings()

  if (flags.dryRun) {
    console.log('ℹ️  Modo --dry-run: nenhum arquivo será escrito\n')
  }

  const { config, project } = await loadConfig()
  if (flags.only !== undefined) assertValidOnly(flags.only, config)

  await warnThirdPartyHarnessDep(process.cwd())

  const writer = await OutputWriter.open(process.cwd(), { dryRun: flags.dryRun })
  let report: SyncReport
  try {

  const contextUpdated = await generateContext(project, flags.forceContext, writer)
  if (contextUpdated) {
    console.log(`📄 core/context.md ${flags.dryRun ? 'seria atualizado' : 'atualizado'}\n`)
  }

  // Gera SKILL.min.md e reporta métricas de tokens
  {
    const minResults = await generateSkillMinFiles(flags.dryRun, writer)
    const changed = minResults.filter(r => r.changed)
    if (!flags.dryRun && changed.length > 0) {
      const totalBefore = changed.reduce((s, r) => s + r.tokensBefore, 0)
      const totalAfter  = changed.reduce((s, r) => s + r.tokensAfter, 0)
      const pct = Math.round((1 - totalAfter / totalBefore) * 100)
      console.log(`⚡ ${changed.length} skill(s) minificada(s) — ${totalBefore} → ${totalAfter} tokens (-${pct}%)\n`)
    }
  }

  // Skills: link por skill (Linux/Mac/WSL) ou cópia (Windows nativo)
  let ignoreEntries: string[] = []
  let linkResults: SkillsLinkResult[] = []
  if (config.skills) {
    linkResults = await linkSkills({
      projectRoot: process.cwd(),
      source: config.skills.source,
      targets: config.skills.targets,
      dryRun: flags.dryRun,
      writer,
    })
    printLinkResults(process.cwd(), linkResults, flags.dryRun)
    ignoreEntries = linkIgnoreEntries(process.cwd(), linkResults)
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
    registry.skillGlobs = buildSkillGlobs(registry.skills)
    console.log()
  }
  if (registered.hooks.length > 0) {
    registered.hooks.forEach(h =>
      console.log(`🆕 hook detectado e registrado: ${h.name}`)
    )
    registry.hooks.push(...registered.hooks)
    console.log()
  }
  // Peso real de cada hook (só em memória; o index.json não é regravado)
  for (const hook of registry.hooks) {
    const raw = await readFile(resolve(process.cwd(), '.harness/hooks', hook.file), 'utf-8').catch(() => null)
    if (raw !== null) hook.weight = Math.round((await countTokens(raw)) / 10) * 10
  }

  // Skills que o projeto mantém em .claude/skills etc.: só entram no índice
  const projectSkills = await discoverProjectSkills({
    projectRoot: process.cwd(),
    folders: [...DEFAULT_SKILL_FOLDERS, ...(config.skills?.targets ?? [])],
    source: config.skills?.source ?? '.harness/skills',
    harnessSkills: registry.skills.map(s => s.name),
    writer,
  })

  // Gera _index.md legíveis para a IA a partir dos JSONs
  const indexFiles = await generateIndexFiles(
    registry.skills,
    registry.commands,
    registry.hooks,
    flags.dryRun,
    writer,
    projectSkills,
  )
  if (indexFiles.length > 0) {
    const verb = flags.dryRun ? 'seria atualizado' : 'atualizado'
    indexFiles.forEach(f => console.log(`📋 ${relative(process.cwd(), f)} ${verb}`))
    console.log()
  }

  const external = await findExternalSources(process.cwd(), registry)
  if (external.length) {
    console.warn('⚠️  Links para fora do projeto: o conteúdo entra nos arquivos gerados. Confira antes de commitar:')
    external.forEach(path => console.warn(`   ${path}`))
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
  const alwaysOn: Record<string, string[]> = {}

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
    alwaysOn[toolName] = result.alwaysOn ?? []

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

  const gitignore = await updateGitignore(
    process.cwd(),
    [...ignoreEntries, ...ruleFiles.map(f => relative(process.cwd(), f))],
    { create: false, dryRun: flags.dryRun },
  )
  const hidden = await legacyIgnoreWarnings(process.cwd(), writer)
  if (hidden.length) {
    console.log('⚠️  O .gitignore antigo esconde do git conteúdo seu. Remova as linhas:')
    hidden.forEach(line => console.log(`   ${line}`))
    console.log()
  }

  const missing = missingPlaceholders()
  if (missing.length) {
    console.log(`⚠️  Preencha em project-details.json: ${missing.join(', ')}\n`)
  }

  printResultsSummary(writer.results, flags.dryRun)

  const knowledge = await knowledgeStatus(process.cwd())
  if (!knowledge.glossary || !knowledge.mistakes) {
    const counts = KNOWLEDGE_FILES.map(f => `${f.label} ${knowledge[f.key]}`).join(', ')
    console.log(`📚 Conhecimento do projeto: ${counts}. Para preencher: /harness:setup\n`)
  }

  if (!flags.dryRun) {
    await printContextBudgetWarnings(config, alwaysOn)
  }

  report = {
    results: writer.results,
    links: linkResults,
    registered: [
      ...registered.skills.map(s => `.harness/skills/${s.name}`),
      ...registered.hooks.map(h => `.harness/hooks/${h.file}`),
    ],
    alwaysOn,
    missingPlaceholders: missing,
    hiddenByGitignore: hidden,
    gitignoreOutdated: gitignore === 'updated' || gitignore === 'created',
  }

  } finally {
    await writer.save()
  }

  console.log('\n✨ harness sync concluído')
  return report
}
