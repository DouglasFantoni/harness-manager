import { readFile } from 'fs/promises'
import { matter } from '../frontmatter.js'
import { splitFrontmatter } from '../skill-frontmatter.js'
import { basename, resolve } from 'path'
import { DEFAULT_AGENT_SKILLS_MIRROR_ROOT } from '../config.js'
import { glossaryPointer } from '../content-status.js'
import { loadAllRules } from '../harness-utils.js'
import { qualifyHarnessPaths } from '../harness-paths.js'
import { resolvePlaceholders } from '../resolver.js'
import { OutputWriter, withWriter, escapesProject } from '../safe-write.js'
import type { AdapterResult, ProjectDetails, Registry, ToolConfig } from '../types.js'
import { generateCursorHooks } from './cursor-hooks.js'
import { mirrorHarnessAgentSkills } from './cursor-mirror-skills.js'
import { generateMcpRecommended } from './mcp-recommended.js'

const LEGACY_MDC =
  /^---\r?\ndescription: .*\r?\nalwaysApply: (true|false)\r?\nglobs: .*\r?\n---\r?\n\r?\n# (Command: \/|Skill auto-carregada: |Harness — )/

/** .mdc de versões que ainda não punham a linha de identificação. */
export const isOldMdc = (existing: string) => LEGACY_MDC.test(existing)

/** Linha que os .mdc gerados levam logo após o frontmatter. */
const GENERATED_MDC = /^---\r?\n[\s\S]*?\r?\n---\r?\n\r?\n<!-- gerado por harness sync; edite \.harness\/ -->\r?\n/

/**
 * Reconhece um .mdc do harness sem depender do manifesto, que fica fora do git:
 * num clone novo os .mdc versionados precisam continuar sendo atualizados.
 * Sem manifesto não dá para saber se houve edição, então a regravação faz backup.
 */
export const isGeneratedMdc = (existing: string) => isOldMdc(existing) || GENERATED_MDC.test(existing)

function getRoot() { return process.cwd() }
function harnessRoot() { return resolve(getRoot(), '.harness') }

export interface CursorAdapterOptions {
  /**
   * When true, skips the legacy mirrorHarnessAgentSkills step.
   * Set by runSync when `config.skills.targets` is configured —
   * skills are already linked via symlink/copy at that point.
   */
  skipSkillsMirror?: boolean
}

export class CursorAdapter {
  constructor(
    private toolConfig: ToolConfig,
    private project: ProjectDetails,
    private registry: Registry,
    private options: CursorAdapterOptions = {},
  ) {}

  async generate(dryRun = false, writer?: OutputWriter): Promise<AdapterResult> {
    return withWriter(getRoot(), dryRun, writer, out => this.generateWith(out, dryRun))
  }

  private async generateWith(out: OutputWriter, dryRun: boolean): Promise<AdapterResult> {
    const first = out.results.length
    const files: string[] = []
    const root = getRoot()
    const rulesDir = resolve(root, this.toolConfig.rules_folder!)

    // Skills mirror — skipped when skills.targets handles linking natively
    if (!this.options.skipSkillsMirror) {
      const mirrorRootRel = this.agentSkillsMirrorRootRel()
      const mirrorFiles = await mirrorHarnessAgentSkills({
        projectRoot: root,
        mirrorRootRel,
        dryRun,
        writer: out,
        project: this.project,
      })
      files.push(...mirrorFiles)
    }

    const hookFiles = await generateCursorHooks({
      projectRoot: root,
      harnessHooks: this.registry.hooks,
      dryRun,
      writer: out,
      project: this.project,
    })
    files.push(...hookFiles)

    if (this.toolConfig.supports_mcp) {
      const mcp = await generateMcpRecommended({ projectRoot: root, dryRun, writer: out })
      files.push(mcp.jsonPath, mcp.docPath)
    }

    // 1. Regra principal — alwaysApply: true, sem globs
    const mainContent = await this.buildMainRule()
    const mainPath = resolve(rulesDir, 'harness-main.mdc')
    const resolvedMain = resolvePlaceholders(mainContent, this.project, { missing: 'label' })
    await out.writeFile(mainPath, resolvedMain, { isLegacy: isGeneratedMdc })
    files.push(mainPath)

    // 2. Uma .mdc por command suportado
    const supported = this.registry.commands.filter(cmd =>
      cmd.supported_by.includes('cursor')
    )

    for (const cmd of supported) {
      const filePath = resolve(harnessRoot(), 'commands', cmd.file)
      const raw = await readFile(filePath, 'utf-8').catch(() => null)
      if (!raw) continue

      const { data, content } = matter(raw)
      const resolved = await qualifyHarnessPaths(
        resolvePlaceholders(content, this.project, { missing: 'label' }),
        getRoot(),
        path => out.has(path),
      )

      const mdc = this.buildMdc({
        description: data.description ?? cmd.description,
        alwaysApply: false,
        globs: data.globs ?? [],
        content: resolved,
      })

      const cmdSlug = cmd.name.replace('/', '')
      const cmdPath = resolve(rulesDir, `cmd-${cmdSlug}.mdc`)
      await out.writeFile(cmdPath, mdc, { isLegacy: isGeneratedMdc })
      files.push(cmdPath)
    }

    // 3. Lazy loading — uma .mdc por skill que declara globs
    //    Carregada automaticamente pelo Cursor quando o arquivo aberto
    //    corresponde ao glob, sem ocupar contexto em outros momentos
    for (const mapping of this.registry.skillGlobs) {
      const skillPath = resolve(harnessRoot(), `skills/${mapping.skill}/SKILL.md`)
      const minPath = resolve(harnessRoot(), `skills/${mapping.skill}/SKILL.min.md`)
      // o conteúdo vai inteiro para o .mdc: link para fora do projeto não é copiado
      if (await escapesProject(skillPath, getRoot()) || await escapesProject(minPath, getRoot())) {
        console.warn(`⚠️  skills/${mapping.skill}: link para fora do projeto — não copiado`)
        continue
      }
      const raw = await readFile(skillPath, 'utf-8').catch(() => null)
      if (!raw) continue

      // Usa a versão minificada se existir, senão a completa
      const minRaw = await out.read(minPath)
      // o frontmatter da skill não pode aparecer no meio da regra
      const content = splitFrontmatter(minRaw ?? raw).body

      const mdc = this.buildMdc({
        description: mapping.description,
        alwaysApply: false,
        globs: [mapping.glob],
        content: resolvePlaceholders(
          `# Skill auto-carregada: ${mapping.skill}\n\n${content.trim()}`,
          this.project,
          { missing: 'label' },
        ),
      })

      const skillSlug = mapping.skill.replace(/[^a-z0-9-]/g, '-')
      const globSlug = mapping.glob
        .replace(/\*\*/g, '').replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
      const skillPath2 = resolve(rulesDir, `skill-${skillSlug}-${globSlug}.mdc`)
      await out.writeFile(skillPath2, mdc, { isLegacy: isGeneratedMdc })
      files.push(skillPath2)
    }

    // .mdc gerados de commands/skills que deixaram de existir
    const keep = new Set(files)
    for (const owned of out.ownedUnder(rulesDir)) {
      if (/^(cmd|skill)-.*\.mdc$/.test(basename(owned)) && !keep.has(owned)) {
        await out.removeOwned(owned, rulesDir)
      }
    }

    return { files, results: out.results.slice(first), alwaysOn: [mainPath] }
  }

  /** Normalized relative path; matches `tools.cursor.agent_skills_mirror_root` in harness.config.json. */
  private agentSkillsMirrorRootRel(): string {
    const raw = this.toolConfig.agent_skills_mirror_root
    if (raw === undefined || raw === null) return DEFAULT_AGENT_SKILLS_MIRROR_ROOT
    const s = raw.trim().replace(/\/+$/, '')
    return s || DEFAULT_AGENT_SKILLS_MIRROR_ROOT
  }

  private async buildMainRule(): Promise<string> {
    const rulesContent = await loadAllRules(harnessRoot())
    const glossary = await glossaryPointer(getRoot())

    const skillsNote = this.options.skipSkillsMirror
      ? 'Skills em `.cursor/skills/<nome>/` (link para `.harness/skills/`; cópia no Windows).'
      : `Cópias para Agent Skills do Cursor (layout nativo, geradas): \`${this.agentSkillsMirrorRootRel()}/\` — não edite à mão (caminho em \`harness.config.json\` → \`tools.cursor.agent_skills_mirror_root\`).`

    return this.buildMdc({
      description: `Harness principal — ${this.project.project.name}`,
      alwaysApply: true,
      globs: [],
      content: `# Harness — ${this.project.project.name}

**Fonte canônica:** edite skills e hooks em \`.harness/skills/\` e \`.harness/hooks/\`, depois rode \`harness sync\`.

Antes de qualquer task, consulte \`.harness/hooks/pre-task.md\`.
Índice de skills: \`.harness/skills/_index.md\`.
${skillsNote}
Em caso de erro: \`.harness/hooks/on-error.md\`.${glossary ? `\n${glossary}` : ''}
Hooks executáveis (prompt): \`.cursor/hooks.json\` (gerado do harness; entradas \`_harness\` são substituídas no sync).
${this.toolConfig.supports_mcp ? 'MCP recomendado: `.cursor/MCP-RECOMMENDED.md` e template `.cursor/mcp.recommended.json` (copie para `mcp.json`).' : ''}

${rulesContent.trim()}`,
    })
  }

  private buildMdc(opts: {
    description: string
    alwaysApply: boolean
    globs: string[]
    content: string
  }): string {
    const globsStr = opts.globs.length ? JSON.stringify(opts.globs) : '[]'
    return `---
description: ${String(opts.description).replace(/\s*[\r\n]+\s*/g, ' ')}
alwaysApply: ${opts.alwaysApply}
globs: ${globsStr}
---

<!-- gerado por harness sync; edite .harness/ -->

${opts.content.trim()}`
  }
}
