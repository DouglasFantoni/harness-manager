import { readFile } from 'fs/promises'
import { resolve } from 'path'
import { glossaryPointer } from '../content-status.js'
import { matter } from '../frontmatter.js'
import { resolvePlaceholders } from '../resolver.js'
import { loadAllRules } from '../harness-utils.js'
import { OutputWriter, withWriter } from '../safe-write.js'
import { generateClaudeCommands, type ClaudeCommand } from './claude-commands.js'
import type { ToolConfig, ProjectDetails, Registry, AdapterResult } from '../types.js'

function getRoot() { return process.cwd() }
function harnessRoot() { return resolve(getRoot(), '.harness') }

function isLegacyContextFile(existing: string): boolean {
  return existing.startsWith('# CLAUDE.md — ') &&
    existing.includes('> Gerado pelo harness sync. Não edite manualmente.')
}

export class ClaudeCodeAdapter {
  constructor(
    private toolConfig: ToolConfig,
    private project: ProjectDetails,
    private registry: Registry,
  ) {}

  async generate(dryRun = false, writer?: OutputWriter): Promise<AdapterResult> {
    return withWriter(getRoot(), dryRun, writer, out => this.generateWith(out))
  }

  private async generateWith(out: OutputWriter): Promise<AdapterResult> {
    const first = out.results.length
    const slashCommands = this.toolConfig.slash_commands !== false
    const { commands, files: commandFiles } = await generateClaudeCommands({
      projectRoot: getRoot(),
      commands: this.registry.commands,
      project: this.project,
      enabled: slashCommands,
      writer: out,
    })

    const sections: string[] = []

    sections.push(this.buildHeader())
    sections.push(`## Regras Globais\n\n${await loadAllRules(harnessRoot())}`)
    sections.push(await this.loadSection('core/context.md', '## Contexto do Projeto', out))
    sections.push(await glossaryPointer(getRoot()))
    sections.push(await this.buildSkillsIndex(out))
    sections.push(await this.loadSection('hooks/pre-task.md', '## Pre-Task Hook'))
    sections.push(await this.loadSection('hooks/on-error.md', '## On-Error Hook'))
    sections.push([
      '## Outros Hooks',
      'Consulte `.harness/hooks/` para: `post-task`, `on-ambiguity`, `on-skill-load`, `on-command`',
    ].join('\n'))
    sections.push(this.buildCommands(commands, slashCommands))
    sections.push(await this.buildSkillsLazyIndex(out))

    const content = sections.filter(Boolean).join('\n\n---\n\n')
    const resolved = resolvePlaceholders(content, this.project, { missing: 'label' })

    const outputPath = resolve(getRoot(), this.toolConfig.context_file!)
    const generatedPath = resolve(harnessRoot(), 'commands/generated/claude-code/CLAUDE.md')

    // a cópia gerada anterior identifica um CLAUDE.md no formato antigo
    const legacyCopy = await readFile(generatedPath, 'utf-8').catch(() => undefined)
    await out.writeBlock(outputPath, resolved, { isLegacy: isLegacyContextFile, legacyCopy })
    await out.writeFile(generatedPath, resolved, { isLegacy: () => true })

    return {
      files: [...commandFiles, outputPath, generatedPath],
      results: out.results.slice(first),
      alwaysOn: [outputPath],
    }
  }

  private buildHeader(): string {
    return `# AI Harness — ${this.project.project.name}

> Gerado pelo harness sync. Não edite manualmente.
> Para atualizar: \`harness sync\`
> Fonte: \`.harness/\`

## Harness

Este projeto usa o [AI Harness Framework](https://github.com/DouglasFantoni/harness-manager).

Antes de qualquer task, siga \`.harness/hooks/pre-task.md\`.
Skills disponíveis em \`.harness/skills/_index.md\`.`
  }

  private async buildSkillsIndex(out: OutputWriter): Promise<string> {
    const content = (await out.read(resolve(harnessRoot(), 'skills/_index.md'))) ?? ''
    return `## Skills\n\n${content}\n\n> Para detalhes de uma skill: \`.harness/skills/{domain}/SKILL.md\``
  }

  private buildCommands(commands: ClaudeCommand[], slashCommands: boolean): string {
    if (!commands.length) return ''
    const lines = commands.map(c =>
      slashCommands
        ? `- \`${c.slash}\`: ${c.description}`
        : `- ${c.description}: leia \`${c.source}\``)
    return `## Comandos\n\n${lines.join('\n')}`
  }

  private async buildSkillsLazyIndex(out: OutputWriter): Promise<string> {
    if (!this.registry.skillGlobs.length) return ''

    const lines = [
      '## Skills com carregamento automático',
      '',
      'As skills abaixo são carregadas automaticamente quando você trabalha',
      'em arquivos que correspondem ao padrão indicado.',
      'Leia o SKILL.md correspondente antes de agir nesses arquivos.',
      '',
    ]

    for (const mapping of this.registry.skillGlobs) {
      const minPath = `skills/${mapping.skill}/SKILL.min.md`
      const fullPath = `skills/${mapping.skill}/SKILL.md`

      // Prefere versão minificada se existir
      const hasMin = (await out.read(resolve(harnessRoot(), minPath))) !== null

      const skillFile = hasMin ? minPath : fullPath

      lines.push(`### \`${mapping.glob}\` → skill \`${mapping.skill}\``)
      lines.push(`Ao abrir/editar arquivos que correspondem a \`${mapping.glob}\`,`)
      lines.push(`leia \`.harness/${skillFile}\` antes de qualquer ação.`)
      lines.push('')
    }

    return lines.join('\n')
  }

  private async loadSection(relativePath: string, title: string, out?: OutputWriter): Promise<string> {
    const path = resolve(harnessRoot(), relativePath)
    const raw = out ? await out.read(path) : await readFile(path, 'utf-8').catch(() => null)
    if (!raw) return ''
    const { content } = matter(raw)
    return `${title}\n\n${content.trim()}`
  }
}
