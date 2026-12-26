import { readFile } from 'fs/promises'
import { matter } from '../frontmatter.js'
import { resolve } from 'path'
import { DEFAULT_COPILOT_MIRROR_ROOT } from '../config.js'
import { countEntries } from '../content-status.js'
import { loadAllRules } from '../harness-utils.js'
import { resolvePlaceholders } from '../resolver.js'
import { OutputWriter, withWriter } from '../safe-write.js'
import type { AdapterResult, ProjectDetails, Registry, ToolConfig } from '../types.js'
import {
    buildCopilotHooksIndex,
    buildCopilotSkillsIndex,
    mirrorHarnessForCopilot,
} from './copilot-mirror.js'

function getRoot() { return process.cwd() }
function harnessRoot() { return resolve(getRoot(), '.harness') }

export class CopilotAdapter {
  constructor(
    private toolConfig: ToolConfig,
    private project: ProjectDetails,
    private registry: Registry,
  ) {}

  async generate(dryRun = false, writer?: OutputWriter): Promise<AdapterResult> {
    return withWriter(getRoot(), dryRun, writer, out => this.generateWith(out, dryRun))
  }

  private async generateWith(writer: OutputWriter, dryRun: boolean): Promise<AdapterResult> {
    const root = getRoot()
    const first = writer.results.length
    const mirrorRootRel = this.copilotMirrorRootRel()

    const mirrorFiles = await mirrorHarnessForCopilot({
      projectRoot: root,
      mirrorRootRel,
      skills: this.registry.skills,
      hooks: this.registry.hooks,
      dryRun,
      writer,
      project: this.project,
    })

    const sections: string[] = []
    sections.push(this.buildHeader(mirrorRootRel))
    sections.push(`## Regras Globais\n\n${await loadAllRules(harnessRoot())}`)
    sections.push(await this.loadGlossary())
    sections.push(await this.loadSection('core/context.md', '## Contexto do Projeto', writer))
    sections.push(buildCopilotHooksIndex(mirrorRootRel, this.registry.hooks))
    sections.push(buildCopilotSkillsIndex(mirrorRootRel, this.registry.skills))
    sections.push(await this.buildCommandsSummary())

    const content = sections.filter(Boolean).join('\n\n---\n\n')
    const resolved = resolvePlaceholders(content, this.project, { missing: 'label' })

    const outputPath = resolve(root, this.toolConfig.context_file!)

    await writer.writeBlock(outputPath, resolved, {
      isLegacy: existing =>
        existing.startsWith('# GitHub Copilot Instructions — ') &&
        existing.includes('> Gerado pelo harness sync. Não edite manualmente.'),
    })
    return {
      files: [...mirrorFiles, outputPath],
      results: writer.results.slice(first),
      alwaysOn: [outputPath],
    }
  }

  private copilotMirrorRootRel(): string {
    const raw = this.toolConfig.copilot_mirror_root
    if (raw === undefined || raw === null) return DEFAULT_COPILOT_MIRROR_ROOT
    const s = raw.trim().replace(/\/+$/, '')
    return s || DEFAULT_COPILOT_MIRROR_ROOT
  }

  private buildHeader(mirrorRootRel: string): string {
    return `# GitHub Copilot Instructions — ${this.project.project.name}

> Gerado pelo harness sync. Não edite manualmente.
> Fonte: \`.harness/\` — espelho compacto em \`${mirrorRootRel}/\`

Copilot não usa slash commands; invoque workflows pela descrição (ex.: "explique este trecho" para /explain).
Antes de qualquer task, leia \`${mirrorRootRel}/hooks/pre-task.md\`.`
  }

  private async loadGlossary(): Promise<string> {
    const raw = await readFile(resolve(harnessRoot(), 'core/glossary.md'), 'utf-8').catch(() => null)
    if (!raw) return ''
    const { content } = matter(raw)
    const trimmed = content.trim()
    if (!countEntries(content)) return ''
    return `## Glossário\n\n${trimmed}`
  }

  private async buildCommandsSummary(): Promise<string> {
    const supported = this.registry.commands.filter(cmd =>
      cmd.supported_by.includes('copilot'),
    )

    if (!supported.length) {
      return [
        '## Comandos Harness',
        '',
        'Nenhum command marcado com `supported_by: copilot`. Adicione em `.harness/commands/shared/*.md` se quiser listá-los aqui.',
      ].join('\n')
    }

    const lines = [
      '## Comandos Harness (invocar por descrição)',
      '',
      'Peça explicitamente, ex.: "execute o fluxo /explain neste trecho".',
      '',
    ]
    for (const cmd of supported) {
      lines.push(`- **${cmd.name}**: ${cmd.description}`)
    }
    return lines.join('\n')
  }

  private async loadSection(relativePath: string, title: string, out: OutputWriter): Promise<string> {
    const raw = await out.read(resolve(harnessRoot(), relativePath))
    if (!raw) return ''
    const { content } = matter(raw)
    const trimmed = content.trim()
    if (!trimmed) return ''
    return `${title}\n\n${trimmed}`
  }
}
