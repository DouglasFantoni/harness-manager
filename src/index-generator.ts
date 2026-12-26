import { resolve } from 'path'
import { OutputWriter, withWriter } from './safe-write.js'
import type { ProjectSkill } from './project-skills.js'
import type { SkillMeta, CommandMeta, HookMeta } from './types.js'

function harnessRoot() { return resolve(process.cwd(), '.harness') }

/**
 * Gera os _index.md legíveis pela IA a partir dos JSONs de fonte de verdade.
 * Chamado pelo sync após carregar o registry.
 */
export async function generateIndexFiles(
  skills: SkillMeta[],
  commands: CommandMeta[],
  hooks: HookMeta[],
  dryRun = false,
  writer?: OutputWriter,
  projectSkills: ProjectSkill[] = [],
): Promise<string[]> {
  return withWriter(process.cwd(), dryRun, writer, async out => {
    const writes = [
      await generateSkillsIndex(skills, projectSkills, out),
      await generateCommandsIndex(commands, out),
      await generateHooksIndex(hooks, out),
    ]
    return writes.filter((p): p is string => p !== null)
  })
}

// ─── Skills _index.md ─────────────────────────────────────────────────────────

/** Teto de skills do projeto no índice (ele é lido em toda sessão). */
const MAX_PROJECT_SKILLS = 40

function projectSkillsSection(projectSkills: ProjectSkill[]): string {
  if (!projectSkills.length) return ''
  const shown = projectSkills.slice(0, MAX_PROJECT_SKILLS)
  const more = projectSkills.length - shown.length
  return [
    '## Skills do projeto (fora do harness)',
    '',
    'Mantidas pelo projeto nas pastas das ferramentas. O harness só as lista: não move, não copia e não altera.',
    'Use-as como as demais: leia o arquivo indicado quando o domínio do arquivo ou da task corresponder.',
    '',
    '| Skill | Arquivo | Quando usar |',
    '|-------|---------|-------------|',
    ...shown.map(s => `| \`${s.name}\` | \`${s.path}\` | ${s.description || '—'} |`),
    ...(more > 0 ? ['', `… e mais ${more} nas mesmas pastas.`] : []),
    '',
    '',
  ].join('\n')
}

async function generateSkillsIndex(
  skills: SkillMeta[],
  projectSkills: ProjectSkill[],
  out: OutputWriter,
): Promise<string | null> {
  const rows = skills.map(s => {
    const exposes = s.exposes_command.length ? s.exposes_command.join(', ') : '—'
    const required = s.required_by.length ? s.required_by.join(', ') : '—'
    const syncBadge = s.source ? '🔄' : '📁'
    return `| ${syncBadge} \`${s.name}\` | ${s.domain} | ~${s.weight} | ${exposes} | ${required} |`
  })

  const content = `# Skills Registry

> ⚠️ Gerado automaticamente pelo \`harness sync\` — não edite manualmente.
> Fonte de verdade: \`skills/index.json\`

| Skill | Domínio | Peso ~ | Expõe Command | Carregada por |
|-------|---------|--------|---------------|---------------|
${rows.join('\n')}

${projectSkillsSection(projectSkills)}## Legenda

- 🔄 Skill da registry oficial (sincronizável via \`harness skill-sync\`)
- 📁 Skill local do projeto

## Regra de carregamento

A IA deve:
1. Identificar o domínio do arquivo ou task atual
2. Carregar apenas a skill correspondente
3. Verificar se \`load_with\` sugere skill complementar
4. Garantir que a soma dos pesos não ultrapasse **40% do \`context_tokens_est\`** da tool ativa
`

  return writeIfChanged(resolve(harnessRoot(), 'skills/_index.md'), content, out)
}

// ─── Commands _index.md ───────────────────────────────────────────────────────

async function generateCommandsIndex(commands: CommandMeta[], out: OutputWriter): Promise<string | null> {
  const rows = commands.map(cmd => {
    const cursor  = cmd.supported_by.includes('cursor')      ? '✅' : '❌'
    const claude  = cmd.supported_by.includes('claude-code') ? '✅' : '❌'
    const copilot = cmd.supported_by.includes('copilot')     ? '✅' : '❌'
    return `| \`${cmd.name}\` | ${cmd.description} | ${cursor} | ${claude} | ${copilot} | \`${cmd.file}\` |`
  })

  const content = `# Commands Registry

> ⚠️ Gerado automaticamente pelo \`harness sync\` — não edite manualmente.
> Fonte de verdade: \`commands/index.json\`

| Comando | Descrição | Cursor | Claude Code | Copilot | Arquivo |
|---------|-----------|--------|-------------|---------|---------|
${rows.join('\n')}

## Regra do sync

Apenas commands com ✅ para a tool ativa são gerados no adapter correspondente.
Commands com ❌ são ignorados silenciosamente para aquela tool.
`

  return writeIfChanged(resolve(harnessRoot(), 'commands/_index.md'), content, out)
}

// ─── Hooks _index.md ──────────────────────────────────────────────────────────

async function generateHooksIndex(hooks: HookMeta[], out: OutputWriter): Promise<string | null> {
  const rows = hooks.map(h => {
    const blocks = h.blocks ? '✅ Sim' : '❌ Não'
    return `| \`${h.name}\` | ${h.triggers} | ${blocks} | ~${h.weight} |`
  })

  const alwaysLoad = hooks.filter(h => h.always_load).map(h => `\`${h.name}\``).join(', ')

  const content = `# Hooks Registry

> ⚠️ Gerado automaticamente pelo \`harness sync\` — não edite manualmente.
> Fonte de verdade: \`hooks/index.json\`

| Hook | Dispara quando | Bloqueia execução? | Peso ~ |
|------|---------------|-------------------|--------|
${rows.join('\n')}

## Regras de carregamento

- Always load: ${alwaysLoad}
- Os demais são \`load_on_demand\` — carregados apenas quando o momento chega
- A soma de todos os hooks ativos nunca deve ultrapassar 20% do \`context_tokens_est\`

## Sequência garantida para slash commands

\`\`\`
on-command → on-skill-load → pre-task → EXECUÇÃO → post-task
                                  ↑
                            on-error (se falhar)
                            on-ambiguity (se ambíguo)
\`\`\`
`

  return writeIfChanged(resolve(harnessRoot(), 'hooks/_index.md'), content, out)
}

// ─── Utilitário ───────────────────────────────────────────────────────────────

async function writeIfChanged(path: string, content: string, out: OutputWriter): Promise<string | null> {
  const { status } = await out.writeFile(path, content, {
    isLegacy: existing =>
      existing.includes('Gerado automaticamente pelo') ||
      /^# (Skills|Commands|Hooks) Registry/.test(existing),
  })
  return status === 'created' || status === 'updated' ? path : null
}
