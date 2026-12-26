import { readFile } from 'fs/promises'
import matter from 'gray-matter'
import { resolve } from 'path'
import { resolvePlaceholders } from '../resolver.js'
import type { OutputWriter } from '../safe-write.js'
import type { CommandMeta, ProjectDetails } from '../types.js'

export const CLAUDE_COMMANDS_DIR = '.claude/commands/harness'

/** `/harness-update` → `update` (o namespace `harness:` vem da subpasta). */
export function claudeCommandName(name: string): string {
  return name
    .replace(/^\//, '')
    .replace(/^harness-/, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export interface ClaudeCommand {
  /** Ex.: `/harness:review` */
  slash: string
  description: string
  /** Fonte, relativa à raiz do projeto. */
  source: string
}

/**
 * Um arquivo por comando em `.claude/commands/harness/`: comando de verdade no
 * menu, carregado só quando usado.
 */
export async function generateClaudeCommands(opts: {
  projectRoot: string
  commands: CommandMeta[]
  project: ProjectDetails
  /** false = `slash_commands: false`: não gera arquivos, só devolve o índice. */
  enabled: boolean
  writer: OutputWriter
}): Promise<{ commands: ClaudeCommand[]; files: string[] }> {
  const dir = resolve(opts.projectRoot, CLAUDE_COMMANDS_DIR)
  const commands: ClaudeCommand[] = []
  const files: string[] = []
  const names = new Map<string, string>()

  for (const cmd of opts.commands.filter(c => c.supported_by.includes('claude-code'))) {
    const raw = await readFile(
      resolve(opts.projectRoot, '.harness/commands', cmd.file), 'utf-8',
    ).catch(() => null)
    if (!raw) continue

    const name = claudeCommandName(cmd.name)
    const clash = names.get(name)
    if (!name || clash) {
      throw new Error(`Comandos "${clash ?? cmd.name}" e "${cmd.name}" geram o mesmo nome "${name}"`)
    }
    names.set(name, cmd.name)

    const { data, content } = matter(raw)
    const description = String(data.description ?? cmd.description)
    commands.push({ slash: `/harness:${name}`, description, source: `.harness/commands/${cmd.file}` })

    if (!opts.enabled) continue
    const body = resolvePlaceholders(content.trim(), opts.project, { missing: 'label' })
    const file = resolve(dir, `${name}.md`)
    await opts.writer.writeFile(file, matter.stringify(`\n${body}\n\nArgumentos recebidos: $ARGUMENTS\n`, { description }))
    files.push(file)
  }

  await opts.writer.removeStale(dir, new Set(files))
  return { commands, files }
}
