import { readFile } from 'fs/promises'
import { matter } from '../frontmatter.js'
import { resolve } from 'path'
import { resolvePlaceholders } from '../resolver.js'
import { OutputWriter, withWriter } from '../safe-write.js'
import type { HookMeta, ProjectDetails } from '../types.js'

/** Harness hook name → Cursor hook events (prompt-based bridge). */
export const HARNESS_HOOK_CURSOR_MAP: Record<
  string,
  Array<{ event: string; matcher?: string; failClosed?: boolean; scope?: string }>
> = {
  'pre-task': [{ event: 'beforeSubmitPrompt' }],
  'on-ambiguity': [{ event: 'beforeSubmitPrompt' }],
  'on-error': [{ event: 'postToolUseFailure' }],
  'post-task': [{ event: 'stop' }],
  'on-skill-load': [{ event: 'preToolUse', matcher: 'Read' }],
  // sem matcher: em beforeSubmitPrompt ele é comparado com `UserPromptSubmit`,
  // não com o texto do prompt, então o escopo vai no próprio texto do hook
  'on-command': [{
    event: 'beforeSubmitPrompt',
    scope:
      'This hook applies only if the submitted prompt starts with a slash command (e.g. "/review"). ' +
      'For any other prompt, return {"ok": true} without evaluating the checklist. ' +
      'Do not block over an item you cannot verify from the hook input.',
  }],
}

const PROMPT_MAX_CHARS = 2400

export interface CursorHookDefinition {
  type: 'prompt'
  prompt: string
  timeout: number
  matcher?: string
  failClosed?: boolean
  _harness: string
}

export interface CursorHooksFile {
  version: number
  hooks: Record<string, CursorHookDefinition[]>
}

export async function readHarnessHookBody(
  harnessRoot: string,
  hook: HookMeta,
): Promise<string | null> {
  const raw = await readFile(resolve(harnessRoot, 'hooks', hook.file), 'utf-8').catch(() => null)
  if (!raw) return null
  // CRLF (autocrlf no Windows) vazaria como \r\n para o hooks.json versionado
  const { content } = matter(raw.replace(/\r\n/g, '\n'))
  return content.trim()
}

export function buildHarnessPromptHook(
  hookName: string,
  body: string,
  opts?: { matcher?: string; failClosed?: boolean; scope?: string },
): CursorHookDefinition {
  const trimmed =
    body.length > PROMPT_MAX_CHARS
      ? `${body.slice(0, PROMPT_MAX_CHARS)}\n\n…(truncated — full text in .harness/hooks/${hookName}.md)`
      : body

  const prompt = [
    `You are enforcing the Harness hook "${hookName}" (source: .harness/hooks/${hookName}.md).`,
    'Apply this checklist/policy to the current agent step. If the hook blocks and requirements are not met, ask the user or stop before proceeding.',
    ...(opts?.scope ? [opts.scope] : []),
    '',
    trimmed,
    '',
    'Hook input context: $ARGUMENTS',
  ].join('\n')

  return {
    type: 'prompt',
    prompt,
    timeout: 20,
    ...(opts?.matcher ? { matcher: opts.matcher } : {}),
    ...(opts?.failClosed ? { failClosed: opts.failClosed } : {}),
    _harness: hookName,
  }
}

export function buildHarnessHooksFromRegistry(
  hooks: HookMeta[],
  bodies: Map<string, string>,
): CursorHooksFile {
  const result: CursorHooksFile = { version: 1, hooks: {} }

  for (const hook of hooks) {
    const mappings = HARNESS_HOOK_CURSOR_MAP[hook.name]
    const body = bodies.get(hook.name)
    if (!mappings?.length || !body) continue

    for (const { event, matcher, failClosed, scope } of mappings) {
      const def = buildHarnessPromptHook(hook.name, body, {
        matcher,
        scope,
        // `blocks` é a política do texto, não licença para travar o Cursor se o
        // modelo do hook falhar ou demorar: failClosed só por pedido explícito
        failClosed: failClosed ?? hook.fail_closed === true,
      })
      if (!result.hooks[event]) result.hooks[event] = []
      result.hooks[event].push(def)
    }
  }

  return result
}

export function mergeCursorHooksFile(
  existing: CursorHooksFile | null,
  harness: CursorHooksFile,
): CursorHooksFile {
  const isHarness = (d: CursorHookDefinition) => Boolean(d && typeof d === 'object' && d._harness)
  const hooks: CursorHooksFile['hooks'] = {}

  // tira as entradas do harness de todos os eventos antes de inserir as novas
  for (const [event, defs] of Object.entries(existing?.hooks ?? {})) {
    const kept = defs.filter(d => !isHarness(d))
    if (kept.length || kept.length === defs.length) hooks[event] = kept
  }
  for (const [event, defs] of Object.entries(harness.hooks)) {
    hooks[event] = [...(hooks[event] ?? []), ...defs]
  }

  // chaves extras no topo do arquivo são preservadas
  return { ...(existing ?? {}), version: existing?.version ?? harness.version, hooks }
}

/** null = não existe; 'invalid' = existe mas não dá para mesclar. */
async function readHooksFile(path: string): Promise<CursorHooksFile | null | 'invalid'> {
  let raw: string
  try {
    raw = await readFile(path, 'utf-8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    const parsed = JSON.parse(raw)
    const isObject = (v: unknown) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
    if (!isObject(parsed)) return 'invalid'
    if (parsed.hooks !== undefined && !isObject(parsed.hooks)) return 'invalid'
    if (!Object.values(parsed.hooks ?? {}).every(Array.isArray)) return 'invalid'
    return parsed as CursorHooksFile
  } catch {
    return 'invalid'
  }
}

export async function generateCursorHooks(opts: {
  projectRoot: string
  harnessHooks: HookMeta[]
  dryRun: boolean
  writer?: OutputWriter
  project?: ProjectDetails
}): Promise<string[]> {
  const harnessRoot = resolve(opts.projectRoot, '.harness')
  const hooksJsonPath = resolve(opts.projectRoot, '.cursor/hooks.json')
  const promptsDir = resolve(opts.projectRoot, '.cursor/hooks/harness')
  const outFiles: string[] = [hooksJsonPath]

  const bodies = new Map<string, string>()
  for (const hook of opts.harnessHooks) {
    const body = await readHarnessHookBody(harnessRoot, hook)
    if (!body) continue
    bodies.set(hook.name, opts.project
      ? resolvePlaceholders(body, opts.project, { missing: 'label' })
      : body)
  }

  const harnessHooks = buildHarnessHooksFromRegistry(opts.harnessHooks, bodies)

  await withWriter(opts.projectRoot, opts.dryRun, opts.writer, async out => {
    for (const [name, body] of bodies) {
      const promptPath = resolve(promptsDir, `${name}.md`)
      const doc = `# Harness hook: ${name}\n\n> Mirror for debugging. Canonical source: \`.harness/hooks/${name}.md\`\n\n${body}\n`
      await out.writeFile(promptPath, doc, {
        isLegacy: s => s.includes('> Mirror for debugging. Canonical source:'),
      })
      outFiles.push(promptPath)
    }
    await out.removeStale(promptsDir, new Set(outFiles))

    const existing = await readHooksFile(hooksJsonPath)
    if (existing === 'invalid') {
      out.results.push({
        path: hooksJsonPath,
        status: 'conflict',
        reason: 'JSON inválido — corrija ou remova o arquivo',
      })
    } else {
      const merged = mergeCursorHooksFile(existing, harnessHooks)
      // compara o JSON, não o texto, para não reformatar o arquivo da pessoa
      if (!existing || JSON.stringify(existing) !== JSON.stringify(merged)) {
        await out.writeMerged(hooksJsonPath, JSON.stringify(merged, null, 2) + '\n')
      }
    }

    const readmePath = resolve(opts.projectRoot, '.cursor/hooks/README.md')
    await out.writeFile(
      readmePath,
      [
        '# Cursor hooks (Harness)',
        '',
        '`hooks.json` includes prompt hooks generated from `.harness/hooks/*.md`.',
        'Entries tagged with `_harness` are replaced on each `harness sync`.',
        'Other entries in `hooks.json` are preserved.',
        '',
        'See also `.harness/hooks/_index.md` and `MCP-RECOMMENDED.md` for MCP setup.',
        '',
      ].join('\n'),
      { isLegacy: s => s.startsWith('# Cursor hooks (Harness)') },
    )
    outFiles.push(readmePath)
  })

  return outFiles
}
