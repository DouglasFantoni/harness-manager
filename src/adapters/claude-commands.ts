import { readFile } from 'fs/promises'
import { matter } from '../frontmatter.js'
import { resolve } from 'path'
import { qualifyHarnessPaths } from '../harness-paths.js'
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

const ARGUMENTS_LINE = 'Argumentos recebidos: $ARGUMENTS'

/**
 * Formato dos comandos gerados (frontmatter + linha final de argumentos), para
 * reconhecê-los sem o manifesto, que fica fora do git: num clone novo um comando
 * versionado precisa continuar sendo atualizado. A regravação faz backup.
 */
export function isGeneratedCommand(existing: string): boolean {
  return /^---\r?\ndescription: /.test(existing) && existing.trimEnd().endsWith(ARGUMENTS_LINE)
}

/** Comandos de verificação do projeto que um slash command pode rodar sem pedir. */
const VERIFY_COMMANDS = ['typecheck', 'lint', 'test'] as const

const NOT_RUN_NOTE =
  'Se um comando de verificação acima não puder ser executado (sem permissão, sem valor ' +
  'configurado ou ambiente indisponível), escreva "não executado: <comando>" no resultado. ' +
  'Nunca o dê como aprovado sem ter rodado.'

/** Nome de script ou alvo que indica verificação (`lint`, `test:unit`, `type-check`). */
const SCRIPT = '(?:typecheck|type-check|tsc|lint|test|check)(?:[:-](?!fix\\b|watch\\b)[\\w-]+)*'

/**
 * Formas aceitas, por inteiro. Instalar, baixar ou executar pacote
 * (`install`, `add`, `dlx`, `exec`, `go run`, `npx`) não se encaixa em nenhuma.
 */
const SAFE_SHAPES = [
  // workspaces antes do script: -r, --filter <pacote>
  `(?:npm (?:test|t|run ${SCRIPT})(?: --workspaces| --if-present)*)`,
  `(?:(?:pnpm|yarn|bun)(?: -r| --recursive| --filter[ =][@\\w./-]+)*(?: run)? ${SCRIPT})`,
  `(?:composer(?: run)? ${SCRIPT})`,
  `(?:make ${SCRIPT})`,
  '(?:cargo (?:test|check|clippy|fmt --check)(?: --all| --workspace| --all-targets| --all-features)*)',
  '(?:go (?:test|vet)(?: \\./\\.\\.\\.| \\.)?)',
  '(?:dotnet test)',
  '(?:(?:mvn|gradle|\\./gradlew)(?: -q)? (?:test|check|verify|lint))',
  '(?:(?:poetry run )?(?:pytest|mypy|ruff check)(?: -q)?(?: \\.| \\w[\\w-]*/?)?)',
  '(?:tsc(?: --noEmit)?)',
  '(?:vitest run|jest)',
  '(?:eslint(?: \\.| \\w[\\w-]*/?)?(?: --max-warnings[ =]0)?)',
]
const SAFE_COMMAND = new RegExp(`^(?:${SAFE_SHAPES.join('|')})$`)

/**
 * `allowed-tools` com o menor escopo possível: exatamente os comandos de
 * verificação do projeto que o texto do comando manda rodar. Valor fora das
 * formas acima (ou com operador de shell) não entra: o Claude Code pede permissão.
 */
export function allowedToolsFor(source: string, project: ProjectDetails): string[] {
  const tools: string[] = []
  for (const key of VERIFY_COMMANDS) {
    if (!source.includes(`{{commands.${key}}}`)) continue
    const value = project.commands[key]?.trim()
    if (value && SAFE_COMMAND.test(value)) tools.push(`Bash(${value})`)
  }
  return tools
}

/** `/review` → `/harness:review` no título e nas citações a outros comandos. */
export function qualifyCommandNames(text: string, slashByName: Map<string, string>): string {
  let out = text
  for (const [name, slash] of slashByName) {
    const bare = name.replace(/^\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(?<![\\w/:.-])/${bare}(?![\\w/:-])`, 'g'), slash)
  }
  return out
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
  const slashByName = new Map<string, string>()
  const sources: Array<{ name: string; raw: string; cmd: CommandMeta }> = []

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
    slashByName.set(cmd.name, `/harness:${name}`)
    sources.push({ name, raw, cmd })
  }

  for (const { name, raw, cmd } of sources) {
    const { data, content } = matter(raw)
    const description = String(data.description ?? cmd.description)
    commands.push({ slash: `/harness:${name}`, description, source: `.harness/commands/${cmd.file}` })

    if (!opts.enabled) continue

    const allowed = allowedToolsFor(content, opts.project)
    const runsChecks = VERIFY_COMMANDS.some(k => content.includes(`{{commands.${k}}}`))

    let body = resolvePlaceholders(content.trim(), opts.project, { missing: 'label' })
    body = await qualifyHarnessPaths(body, opts.projectRoot, path => opts.writer.has(path))
    body = qualifyCommandNames(body, slashByName)
    if (runsChecks) body += `\n\n${NOT_RUN_NOTE}`

    const frontmatter: Record<string, string> = { description }
    if (allowed.length) frontmatter['allowed-tools'] = allowed.join(', ')

    const file = resolve(dir, `${name}.md`)
    await opts.writer.writeFile(
      file,
      matter.stringify(`\n${body}\n\n${ARGUMENTS_LINE}\n`, frontmatter),
      { isLegacy: isGeneratedCommand },
    )
    files.push(file)
  }

  await opts.writer.removeStale(dir, new Set(files))
  return { commands, files }
}
