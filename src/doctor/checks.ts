import { access, lstat, readdir, readFile, stat } from 'fs/promises'
import { basename, dirname, relative, resolve } from 'path'
import { CLAUDE_COMMANDS_DIR, isGeneratedCommand } from '../adapters/claude-commands.js'
import { isGeneratedMdc, isOldMdc } from '../adapters/cursor.js'
import { mirrorRootProblem } from '../adapters/mirror-guard.js'
import { DEFAULT_AGENT_SKILLS_MIRROR_ROOT, DEFAULT_COPILOT_MIRROR_ROOT } from '../config.js'
import { knowledgeStatus } from '../content-status.js'
import { analyzeContextBudget } from '../context-budget.js'
import { findExternalSources } from '../external-links.js'
import {
  findInstalledThirdParty,
  findThirdPartyHarnessDep,
  hasLocalHarness,
  runsThirdPartyHarness,
} from '../package-check.js'
import { loadRegistry } from '../registry.js'
import { isAllowedTokenEnv, mergeRegistryDefaults } from '../registry-remote.js'
import { extractMeta } from '../remote-meta.js'
import { EDITED_KEPT, isInside, NOT_OURS, resolveReal, STATE_DIR, toPosix } from '../safe-write.js'
import { DEFAULT_SKILL_FOLDERS } from '../project-skills.js'
import { generateSkillMinFiles } from '../skill-minifier.js'
import { LEADS_INTO_SOURCE, LEADS_OUTSIDE } from '../skills-link.js'
import type { SyncReport } from '../sync.js'
import type { HarnessConfig, ProjectDetails } from '../types.js'
import type { Finding } from './index.js'

const KNOWN_TOOLS = ['cursor', 'claude-code', 'copilot']

const exists = (path: string) => access(path).then(() => true, () => false)
const read = (path: string) => readFile(path, 'utf-8').catch(() => null)
const list = (dir: string) => readdir(dir, { withFileTypes: true }).catch(() => [])

/** Uma dependência pode ser uma URL com token: nunca imprimir a credencial. */
const redact = (text: string) => text.replace(/\/\/[^@/\s]+@/g, '//***@')

/** A pasta de destino inteira foi recusada, por questão de segurança. */
const isRefusedTarget = (reason?: string) => reason === LEADS_INTO_SOURCE || reason === LEADS_OUTSIDE

/** Formato que só versões sem manifesto geravam (sem bloco delimitado nem identificação). */
const isOldFormat = (text: string) =>
  isOldMdc(text) ||
  (/^# (CLAUDE\.md|GitHub Copilot Instructions) — /.test(text) && !text.includes('HARNESS:GENERATED:START'))

/** Um achado se houver caminhos; nada se a lista estiver vazia. */
function whenAny(paths: string[], finding: Omit<Finding, 'paths'>): Finding[] {
  return paths.length ? [{ ...finding, paths: [...new Set(paths)].sort() }] : []
}

// ─── Pacote de terceiro ──────────────────────────────────────────────────────

/** Pastas do campo `workspaces` (lista ou `{ packages }`; só o curinga `pasta/*`). */
async function packageWorkspaces(root: string): Promise<string[]> {
  const pkg = await readFile(resolve(root, 'package.json'), 'utf-8').then(JSON.parse).catch(() => null)
  const field = pkg?.workspaces?.packages ?? pkg?.workspaces
  const dirs: string[] = []
  for (const pattern of Array.isArray(field) ? field : []) {
    if (typeof pattern !== 'string' || pattern.startsWith('!')) continue
    const parent = pattern.replace(/\/\*{1,2}$/, '')
    if (parent === pattern) dirs.push(pattern)
    else for (const e of await list(resolve(root, parent))) if (e.isDirectory()) dirs.push(`${parent}/${e.name}`)
  }
  return dirs
}

export async function checkDependencies(root: string, workspaces: string[] = []): Promise<Finding[]> {
  const declared: string[] = []
  const installed: string[] = []
  const commands: string[] = []

  const all = ['.', ...workspaces, ...(await packageWorkspaces(root))]
    .map(d => relative(root, resolve(root, d)))
    .filter(d => isInside(root, resolve(root, d)))
  const dirs = [...new Set(all)]

  for (const dir of dirs) {
    const abs = resolve(root, dir)
    const at = (file: string) => toPosix(relative(root, resolve(abs, file)))
    const local = (await hasLocalHarness(abs)) || (await hasLocalHarness(root))

    declared.push(...(await findThirdPartyHarnessDep(abs)).map(d => `${at('package.json')}: ${redact(d)}`))
    installed.push(...(await findInstalledThirdParty(abs)).map(at))

    const pkg = await readFile(resolve(abs, 'package.json'), 'utf-8').then(JSON.parse).catch(() => null)
    for (const [name, command] of Object.entries(pkg?.scripts ?? {})) {
      if (typeof command === 'string' && runsThirdPartyHarness(command, local)) {
        commands.push(`${at('package.json')}: script "${name}"`)
      }
    }
  }

  const local = await hasLocalHarness(root)
  for (const e of await list(resolve(root, '.github/workflows'))) {
    if (!/\.ya?ml$/.test(e.name)) continue
    const text = (await read(resolve(root, '.github/workflows', e.name))) ?? ''
    text.split('\n').forEach((line, i) => {
      if (!line.trim().startsWith('#') && runsThirdPartyHarness(line, local)) {
        commands.push(`.github/workflows/${e.name}:${i + 1}`)
      }
    })
  }

  for (const dir of dirs) {
    for (const e of await list(resolve(root, dir))) {
      if (!e.isFile() || !/^Dockerfile(\..+)?$|\.Dockerfile$/.test(e.name)) continue
      const text = (await read(resolve(root, dir, e.name))) ?? ''
      text.split('\n').forEach((line, i) => {
        if (!line.trim().startsWith('#') && runsThirdPartyHarness(line, local)) {
          commands.push(`${toPosix(relative(root, resolve(root, dir, e.name)))}:${i + 1}`)
        }
      })
    }
  }

  return [
    ...whenAny(declared, {
      id: 'third-party-package',
      severity: 'error',
      message: 'Dependência do npm com o nome do harness: o que vem do registry é de TERCEIRO, não este projeto',
      fix: 'Remova a linha antes do próximo install e instale o `kit-harness` a partir do código (README, seção Instalação; ainda não está no npm)',
    }),
    ...whenAny(installed, {
      id: 'third-party-installed',
      severity: 'error',
      message: 'O pacote de terceiro está instalado em node_modules',
      fix: 'Remova a dependência do package.json e reinstale; confira o que ele pode ter executado na instalação',
    }),
    ...whenAny(commands, {
      id: 'third-party-npx',
      severity: 'error',
      message: 'Comando que baixa do npm um pacote que não é este projeto',
      fix: 'Instale o `kit-harness` a partir do código e rode `harness <comando>` (ainda não está no npm; não use npx nem instale pelo nome)',
    }),
  ]
}

// ─── Arquivos de configuração ────────────────────────────────────────────────

export async function checkJsonFiles(root: string): Promise<Finding[]> {
  const isObject = (v: unknown) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  const hasList = (key: string, ...fields: string[]) => (v: any) => isObject(v) && Array.isArray(v[key]) &&
    v[key].every((item: any) => isObject(item) && fields.every(f => typeof item[f] === 'string'))
  const isConfig = (v: any) => isObject(v) && isObject(v.tools) &&
    Object.values(v.tools).every(isObject) &&
    (v.context_strategy?.always_load === undefined ||
      (Array.isArray(v.context_strategy.always_load) &&
        v.context_strategy.always_load.every((p: unknown) => typeof p === 'string')))
  const files = [
    { path: '.harness/harness.config.json', required: true, valid: isConfig },
    { path: '.harness/project-details.json', required: true, valid: isObject },
    { path: '.harness/commands/index.json', required: false, valid: hasList('commands', 'name', 'file') },
    { path: '.harness/skills/index.json', required: false, valid: hasList('skills', 'name') },
    { path: '.harness/hooks/index.json', required: false, valid: hasList('hooks', 'file') },
  ]

  const problem = async (path: string, required: boolean, valid: (v: unknown) => boolean) => {
    let raw: string
    try {
      raw = await readFile(resolve(root, path), 'utf-8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return 'não pôde ser lido'
      return required ? 'não existe' : null
    }
    try {
      return valid(JSON.parse(raw)) ? null : 'formato inesperado'
    } catch {
      return 'JSON inválido'
    }
  }

  const broken: string[] = []
  for (const f of files) {
    const reason = await problem(f.path, f.required, f.valid)
    if (reason) broken.push(`${f.path}: ${reason}`)
  }
  const manifest = `${STATE_DIR}/generated.json`
  const badManifest = await problem(manifest, false, (v: any) => isObject(v) && isObject(v.files))

  return [
    ...whenAny(broken, {
      id: 'invalid-json',
      severity: 'error',
      message: 'Arquivos de configuração que o harness não consegue usar',
      fix: 'Corrija o arquivo ou recupere-o do git; se não existe, harness init --force recria o que falta (com backup)',
    }),
    ...whenAny(badManifest ? [`${manifest}: ${badManifest}`] : [], {
      id: 'invalid-manifest',
      severity: 'warning',
      message: 'O registro do que o harness gerou está ilegível e é tratado como vazio',
      fix: 'Apague o arquivo e rode: harness sync',
    }),
  ]
}

export function checkTools(config: HarnessConfig): Finding[] {
  const enabled = Object.entries(config.tools).filter(([, t]) => t?.enabled).map(([name]) => name)
  const unknown = enabled.filter(name => !KNOWN_TOOLS.includes(name))
  const findings: Finding[] = []
  if (!enabled.length) {
    findings.push({
      id: 'no-tools',
      severity: 'warning',
      message: 'Nenhuma ferramenta está ativa: o sync não gera contexto',
      fix: 'Em .harness/harness.config.json, ponha "enabled": true em pelo menos uma de tools',
    })
  }
  if (unknown.length) {
    findings.push({
      id: 'unknown-tool',
      severity: 'warning',
      message: `Ferramentas ativas sem adapter: ${unknown.join(', ')}`,
      fix: `Use um destes nomes em tools: ${KNOWN_TOOLS.join(', ')}`,
    })
  }
  return findings
}

export async function checkRegistryUrls(root: string, config: HarnessConfig): Promise<Finding[]> {
  const registry = mergeRegistryDefaults(config.registry)
  const urls: Array<[string, string | undefined]> = [
    ['registry.skills_base_url', registry.skills_base_url],
    ['registry.rules_base_url', registry.rules_base_url],
    ['registry.manifest_url', registry.manifest_url],
  ]
  const withoutToken: string[] = []
  const ignoredToken: string[] = []
  for (const [scope, cfg] of Object.entries(registry.scopes ?? {})) {
    urls.push([`registry.scopes.${scope}.skills_base_url`, cfg.skills_base_url])
    urls.push([`registry.scopes.${scope}.rules_base_url`, cfg.rules_base_url])
    if (cfg.token_env && !isAllowedTokenEnv(cfg.token_env)) ignoredToken.push(`@${scope}: ${cfg.token_env}`)
    else if (cfg.token_env && !process.env[cfg.token_env]) withoutToken.push(`@${scope}: ${cfg.token_env}`)
  }

  // origem gravada no Meta de cada skill e rule pack instalado
  const installed = [
    ...(await list(resolve(root, '.harness/skills')))
      .filter(e => e.isDirectory() && !e.name.startsWith('_'))
      .map(e => `.harness/skills/${e.name}/SKILL.md`),
    ...(await list(resolve(root, '.harness/core/rules')))
      .filter(e => e.isFile() && e.name.endsWith('.md'))
      .map(e => `.harness/core/rules/${e.name}`),
  ]
  for (const path of installed) {
    const text = await read(resolve(root, path))
    if (text) urls.push([path, extractMeta(text).source])
  }

  const insecure: string[] = []
  const secrets: string[] = []
  for (const [where, raw] of urls) {
    let url: URL
    try {
      url = new URL(raw ?? '')
    } catch {
      continue
    }
    if (url.protocol === 'http:') insecure.push(where)
    if (url.username || url.password) secrets.push(where)
  }

  return [
    ...whenAny(secrets, {
      id: 'registry-credentials',
      severity: 'error',
      message: 'Credencial dentro de URL de registry: vai para o git e não é usada como token',
      fix: 'Tire da URL, use token_env e troque a credencial se ela já foi commitada',
    }),
    ...whenAny(insecure, {
      id: 'registry-http',
      severity: 'warning',
      message: 'Registry sem HTTPS: o conteúdo vira instrução para a IA e pode ser alterado no caminho',
      fix: 'Use https://; por HTTP nenhum token é enviado',
    }),
    ...whenAny(ignoredToken, {
      id: 'registry-token-ignored',
      severity: 'warning',
      message: 'token_env com nome não permitido: o token não é enviado',
      fix: 'Use um nome começado por HARNESS_ ou declare-o em HARNESS_ALLOWED_TOKEN_ENVS no seu ambiente',
    }),
    ...whenAny(withoutToken, {
      id: 'registry-token',
      severity: 'info',
      message: 'Variável de token configurada, mas não definida neste ambiente',
      fix: 'Defina a variável antes de usar skill-add ou skill-sync com este escopo',
    }),
  ]
}

// ─── Referências ─────────────────────────────────────────────────────────────

export async function checkMissingFiles(root: string, config: HarnessConfig): Promise<Finding[]> {
  const registry = await loadRegistry()
  const refs = [
    ...registry.commands.map(c => `.harness/commands/${c.file}`),
    ...registry.hooks.map(h => `.harness/hooks/${h.file}`),
    ...registry.skills.map(s => `.harness/skills/${s.name}/SKILL.md`),
    ...(config.context_strategy?.always_load ?? []).map(p => `.harness/${p}`),
  ]
  const missing: string[] = []
  for (const ref of refs) if (!(await exists(resolve(root, ref)))) missing.push(ref)
  return whenAny(missing, {
    id: 'missing-file',
    severity: 'warning',
    message: 'Registrados no index.json ou em always_load, mas não existem (o sync os ignora)',
    fix: 'Recrie o arquivo ou tire a entrada',
  })
}

export async function checkProjectPaths(root: string, project: ProjectDetails): Promise<Finding[]> {
  const refs = [
    ...(project.structure?.apps ?? []),
    ...(project.structure?.packages ?? []),
    ...(project.context_hints?.entry_points ?? []),
    ...(project.context_hints?.critical_files ?? []),
  ]
  const missing: string[] = []
  for (const ref of refs) {
    if (typeof ref !== 'string' || !ref || /[*{]/.test(ref)) continue
    if (!(await exists(resolve(root, ref)))) missing.push(ref)
  }
  return whenAny(missing, {
    id: 'project-paths',
    severity: 'warning',
    message: 'project-details.json cita caminhos que não existem, e eles vão para o contexto da IA',
    fix: 'Corrija .harness/project-details.json e rode: harness sync',
  })
}

/** O Claude Code só lê sozinho os CLAUDE.md e .claude/rules/; o resto precisa de `@import`. */
export async function checkContextImport(root: string, config: HarnessConfig): Promise<Finding[]> {
  const tool = config.tools['claude-code']
  if (!tool?.enabled || !tool.context_file) return []
  const file = resolve(root, tool.context_file)
  if (['CLAUDE.md', 'CLAUDE.local.md'].includes(basename(file))) return []
  if (isInside(resolve(root, '.claude/rules'), file)) return []

  // um import pode trazer outros; o Claude Code segue até 5 níveis
  const seen = new Set<string>()
  let queue = ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md'].map(c => resolve(root, c))
  for (let depth = 0; depth < 5 && queue.length; depth++) {
    const next: string[] = []
    for (const path of queue) {
      if (seen.has(path) || !isInside(root, path)) continue
      seen.add(path)
      // import dentro de código não é seguido
      const text = ((await read(path)) ?? '')
        .replace(/^ {0,3}(```|~~~)[\s\S]*?(^ {0,3}\1|(?![\s\S]))/gm, '')
        .replace(/`[^`\n]*`/g, '')
      for (const [, target] of text.matchAll(/(?:^|\s)@([^\s`]+)/g)) {
        // o import é relativo ao arquivo que o contém
        const imported = resolve(dirname(path), target)
        if (imported === file) return []
        next.push(imported)
      }
    }
    queue = next
  }
  return [{
    id: 'context-not-imported',
    severity: 'warning',
    message: `O Claude Code não lê ${tool.context_file}: nenhum CLAUDE.md o importa`,
    fix: `Acrescente ao CLAUDE.md da raiz a linha: @${toPosix(relative(root, file))}`,
  }]
}

// ─── Links de skills ─────────────────────────────────────────────────────────

export async function checkLinks(
  root: string,
  config: HarnessConfig,
  plan: SyncReport | null,
): Promise<Finding[]> {
  const rel = (p: string) => toPosix(relative(root, p))
  const targets = [...new Set([...DEFAULT_SKILL_FOLDERS, ...(config.skills?.targets ?? [])])].map(t => resolve(root, t))
  const broken: string[] = []
  const isBroken = async (path: string) =>
    (await lstat(path).catch(() => null))?.isSymbolicLink() && !(await stat(path).catch(() => null))

  for (const target of targets) {
    if (await isBroken(target)) broken.push(rel(target))
    for (const e of await list(target)) {
      if (e.isSymbolicLink() && await isBroken(resolve(target, e.name))) broken.push(rel(resolve(target, e.name)))
    }
  }

  const links = plan?.links ?? []
  const wholeFolder = links.filter(l => l.action === 'unchanged' && targets.includes(l.target))
  const conflicts = links.filter(l => l.action === 'conflict' && !isRefusedTarget(l.reason) && !broken.includes(rel(l.target)))

  return [
    ...whenAny(broken, {
      id: 'broken-link',
      severity: 'warning',
      message: 'Links quebrados nas pastas de skills',
      fix: 'harness sync remove os que apontam para .harness/; os demais, apague ou refaça à mão',
    }),
    ...whenAny(conflicts.map(l => `${rel(l.target)}: ${l.reason}`), {
      id: 'skill-conflict',
      severity: 'warning',
      message: 'Skills do harness que não chegam à ferramenta porque já há algo seu no lugar',
      fix: 'Renomeie uma das duas (a do harness fica em .harness/skills/) e rode harness sync; ' +
        'se é uma cópia antiga do harness (clone no Windows), basta apagá-la antes do sync',
    }),
    ...whenAny(wholeFolder.map(l => rel(l.target)), {
      id: 'legacy-folder-link',
      severity: 'info',
      message: 'Link antigo da pasta inteira de skills: continua valendo, mas não convive com skills só desta ferramenta',
      fix: 'Opcional: apague o link (não a pasta .harness/skills) e rode harness sync para ter um link por skill',
    }),
  ]
}

export async function checkExternalSources(root: string): Promise<Finding[]> {
  return whenAny(await findExternalSources(root, await loadRegistry()), {
    id: 'external-source',
    severity: 'warning',
    message: 'Links para fora do projeto: o conteúdo entra nos arquivos gerados',
    fix: 'Se o compartilhamento é intencional, confira o que vai para o git; se não, troque o link por um arquivo do projeto',
  })
}

// ─── Plano do sync ───────────────────────────────────────────────────────────

export async function checkSyncPlan(
  root: string,
  plan: SyncReport,
  owned: Set<string>,
): Promise<Finding[]> {
  const rel = (p: string) => toPosix(relative(root, p))
  const linkConflicts = plan.links.filter(l => l.action === 'conflict').map(l => l.target)
  const conflicts = plan.results.filter(r =>
    r.status === 'conflict' && !linkConflicts.some(dir => isInside(dir, r.path)))
  const soft = (reason?: string) => reason === NOT_OURS || reason === EDITED_KEPT

  const pending = plan.results.filter(r => r.status !== 'conflict' && r.status !== 'unchanged')
  const edited = pending.filter(r => r.backup && owned.has(r.path))
  // sem registro: ou é de versão antiga, ou o manifesto (fora do git) não veio no clone
  const legacy: string[] = []
  const unrecorded: string[] = []
  for (const r of pending.filter(p => p.backup && !owned.has(p.path))) {
    const old = r.status === 'removed' || isOldFormat((await read(r.path)) ?? '')
    ;(old ? legacy : unrecorded).push(rel(r.path))
  }
  const staleMin = (await generateSkillMinFiles(true)).filter(r => r.changed).map(r => r.path)
  const outdated = [
    ...pending.filter(r => !r.backup).map(r => r.path),
    ...plan.links.filter(l => ['created', 'updated', 'removed'].includes(l.action)).map(l => l.target),
    ...staleMin,
    ...(plan.gitignoreOutdated ? [resolve(root, '.gitignore')] : []),
  ]

  return [
    ...whenAny([
      ...conflicts.filter(r => !soft(r.reason)).map(r => `${rel(r.path)}: ${r.reason}`),
      ...plan.links.filter(l => isRefusedTarget(l.reason)).map(l => `${rel(l.target)}: ${l.reason}`),
    ], {
      id: 'sync-blocked',
      severity: 'error',
      message: 'O sync não consegue atualizar estes arquivos',
      fix: 'Resolva o motivo ao lado de cada um (marcadores, JSON ou link) e rode: harness sync',
    }),
    ...whenAny(conflicts.filter(r => soft(r.reason)).map(r => `${rel(r.path)}: ${r.reason}`), {
      id: 'file-conflict',
      severity: 'warning',
      message: 'Há arquivos seus no lugar de arquivos gerados; o harness não os toca',
      fix: 'Renomeie ou apague o seu arquivo, se quiser a versão do harness, e rode: harness sync',
    }),
    ...whenAny(edited.map(r => rel(r.path)), {
      id: 'edited-generated',
      severity: 'warning',
      message: 'Gerados pelo harness e editados à mão: o próximo sync regrava (com cópia em .harness/.state/backups/)',
      fix: 'Leve a mudança para a fonte em .harness/ e rode: harness sync',
    }),
    ...whenAny(legacy, {
      id: 'legacy-format',
      severity: 'warning',
      message: 'Gerados por uma versão antiga, sem registro do que era seu',
      fix: 'Rode harness sync: atualiza e guarda cópia em .harness/.state/backups/',
    }),
    ...whenAny(unrecorded, {
      id: 'unrecorded-generated',
      severity: 'warning',
      message: 'Gerados diferentes da fonte e sem registro nesta máquina (comum em clone novo: .harness/.state/ não vai ao git)',
      fix: 'Rode harness sync: atualiza e, como podem ter edição manual, guarda cópia em .harness/.state/backups/',
    }),
    ...whenAny(outdated.map(rel), {
      id: 'outdated',
      severity: 'warning',
      message: 'Arquivos gerados ausentes ou diferentes da fonte',
      fix: 'Rode: harness sync',
    }),
    ...whenAny(plan.registered, {
      id: 'unregistered',
      severity: 'warning',
      message: 'Skills ou hooks locais ainda fora do index.json',
      fix: 'Rode: harness sync',
    }),
    ...whenAny(plan.hiddenByGitignore, {
      id: 'legacy-gitignore',
      severity: 'warning',
      message: 'O .gitignore antigo esconde do git conteúdo seu',
      fix: 'Remova estas linhas do .gitignore e versione o conteúdo',
    }),
    ...whenAny(plan.missingPlaceholders, {
      id: 'placeholders',
      severity: 'warning',
      message: 'Valores usados nos textos e vazios: a IA lê "(não configurado)"',
      fix: 'Preencha em .harness/project-details.json e rode: harness sync',
    }),
  ]
}

// ─── Sobras ──────────────────────────────────────────────────────────────────

/**
 * O que sobra da cópia da pasta inteira de skills que versões antigas faziam no
 * Windows: o sync atualiza as skills, mas não apaga índice, modelo nem skills
 * que saíram da fonte. Skills que o índice antigo não cita podem ser da pessoa.
 */
async function oldCopyLeftovers(
  root: string,
  target: string,
  source: string,
  skillsSource: string,
  owned: Set<string>,
): Promise<string[]> {
  // link (da pasta ou acima dela) para a fonte não é cópia
  if (!(await lstat(target).catch(() => null))?.isDirectory()) return []
  const real = await resolveReal(target)
  if (isInside(source, real)) return []
  // skills.source pode ser uma das pastas conferidas: é a fonte, não uma cópia
  const own = await resolveReal(resolve(root, skillsSource))
  if (isInside(own, real)) return []
  if (!(await read(resolve(target, '_index.md')))?.startsWith('# Skills Registry')) return []

  const index = await read(resolve(target, 'index.json'))
  let listed: unknown[] = []
  try {
    listed = JSON.parse(index ?? '{}').skills ?? []
  } catch {}
  const stale: string[] = []
  for (const item of Array.isArray(listed) ? listed : []) {
    const name = (item as { name?: unknown } | null)?.name
    if (typeof name !== 'string' || !/^[\w-]+$/.test(name)) continue
    if (!(await exists(resolve(root, skillsSource, name)))) stale.push(name)
  }

  const found: string[] = []
  for (const name of new Set(['_index.md', 'index.json', '_template', '_harness', ...stale])) {
    const path = resolve(target, name)
    if (!(await exists(path)) || [...owned].some(o => isInside(path, o))) continue
    // a fonte pode estar dentro da pasta: o que se cruza com ela não é sobra
    if (!(await overlaps(path, own))) found.push(path)
  }
  return found
}

/** O caminho (seguindo links) é a fonte das skills, está nela ou a contém. */
async function overlaps(path: string, source: string): Promise<boolean> {
  // link em laço: na dúvida conta como fonte, para nunca sugerir apagá-la
  const real = await resolveReal(path).catch(() => null)
  return real === null || isInside(source, real) || isInside(real, source)
}

export async function checkLeftovers(
  root: string,
  config: HarnessConfig,
  plan: SyncReport,
  owned: Set<string>,
): Promise<Finding[]> {
  const rel = (p: string) => toPosix(relative(root, p))
  const active = new Set(plan.results.map(r => r.path))
  const linked = plan.links.map(l => l.target)
  const skillsSource = config.skills?.source ?? '.harness/skills'
  const own = await resolveReal(resolve(root, skillsSource))
  const orphans: string[] = []
  for (const path of owned) {
    // dentro de .harness/ o init também registra índices do scaffold, que são fonte
    if (isInside(resolve(root, '.harness'), path)) continue
    if (active.has(path) || linked.some(dir => isInside(dir, path))) continue
    // o que foi gerado e hoje está dentro da skills.source é fonte
    if (await exists(path) && !isInside(own, await resolveReal(path))) orphans.push(rel(path))
  }

  const leftovers: string[] = []
  const blocked: string[] = []

  // regras geradas para commands ou skills que não existem mais
  const rulesDir = resolve(root, config.tools.cursor?.rules_folder ?? '.cursor/rules')
  for (const e of await list(rulesDir)) {
    const path = resolve(rulesDir, e.name)
    if (!e.isFile() || !e.name.endsWith('.mdc') || active.has(path) || owned.has(path)) continue
    if (isGeneratedMdc((await read(path)) ?? '')) leftovers.push(rel(path))
  }

  const commandsDir = resolve(root, CLAUDE_COMMANDS_DIR)
  for (const e of await list(commandsDir)) {
    const path = resolve(commandsDir, e.name)
    if (!e.isFile() || active.has(path) || owned.has(path)) continue
    if (isGeneratedCommand((await read(path)) ?? '')) leftovers.push(rel(path))
  }

  const { cursor, copilot } = config.tools
  const mirrors = [
    {
      path: resolve(root, cursor?.agent_skills_mirror_root?.trim() || DEFAULT_AGENT_SKILLS_MIRROR_ROOT),
      default: DEFAULT_AGENT_SKILLS_MIRROR_ROOT,
      active: Boolean(cursor?.enabled && !config.skills),
    },
    {
      path: resolve(root, copilot?.copilot_mirror_root?.trim() || DEFAULT_COPILOT_MIRROR_ROOT),
      default: DEFAULT_COPILOT_MIRROR_ROOT,
      active: Boolean(copilot?.enabled),
    },
  ]
  const source = resolve(await resolveReal(root), '.harness')
  for (const mirror of mirrors) {
    if (mirror.active) {
      const problem = await mirrorRootProblem(root, mirror.path, { quiet: true })
      if (problem) blocked.push(problem)
      continue
    }
    // só a pasta padrão é com certeza do harness; a registrada já saiu em orphan-generated
    const path = resolve(root, mirror.default)
    if (!(await exists(path)) || isInside(source, await resolveReal(path))) continue
    if ([...owned].some(o => isInside(path, o)) || isInside(own, await resolveReal(path))) continue
    if (!(await overlaps(path, own))) leftovers.push(rel(path))
    else {
      // a fonte está dentro do espelho: só o que está ao lado dela é sobra
      for (const e of await list(path)) {
        const child = resolve(path, e.name)
        if (!(await overlaps(child, own))) leftovers.push(rel(child))
      }
    }
  }

  if (await exists(resolve(root, '.harness/skills/_harness'))) leftovers.push('.harness/skills/_harness')

  const targets = new Set([...DEFAULT_SKILL_FOLDERS, ...(config.skills?.targets ?? [])].map(t => resolve(root, t)))
  for (const target of targets) {
    leftovers.push(...(await oldCopyLeftovers(root, target, source, skillsSource, owned)).map(rel))
  }

  return [
    ...whenAny(blocked, {
      id: 'sync-blocked',
      severity: 'error',
      message: 'O espelho de skills não é gerado',
      fix: 'Remova o link indicado (só o link, não o conteúdo) e rode: harness sync',
    }),
    ...whenAny(orphans, {
      id: 'orphan-generated',
      severity: 'warning',
      message: 'Gerados pelo harness, mas nenhuma ferramenta ativa os atualiza mais',
      fix: 'Apague-os se não usa; em arquivo compartilhado (como CLAUDE.md), só o bloco HARNESS:GENERATED',
    }),
    ...whenAny(leftovers, {
      id: 'legacy-leftover',
      severity: 'warning',
      message: 'Sobras de versões antigas que o sync não atualiza nem remove',
      fix: 'Confira se não há nada seu e apague; em pasta de skills.targets, rode harness sync antes (atualiza as skills copiadas)',
    }),
  ]
}

// ─── Contexto ────────────────────────────────────────────────────────────────

export async function checkBudget(config: HarnessConfig, plan: SyncReport): Promise<Finding[]> {
  const report = await analyzeContextBudget({
    ...config,
    context_strategy: { ...config.context_strategy, always_load: config.context_strategy?.always_load ?? [] },
  }, plan.alwaysOn)
  return [
    ...whenAny(
      (report.context ?? []).filter(c => c.overBudget)
        .map(c => `${c.files.map(f => toPosix(f.path)).join(', ')}: ${c.tokens} tokens, limite ${c.limit} (${c.name})`),
      {
        id: 'context-budget',
        severity: 'warning',
        message: 'O contexto lido em toda sessão passa de 50% do context_tokens_est',
        fix: 'Enxugue .harness/core/rules.md, rule packs e hooks, ou ajuste context_tokens_est',
      },
    ),
    ...whenAny(
      report.tools.filter(t => t.overBudget)
        .map(t => `${t.name}: ${t.hooksTokens} tokens, limite ${t.hookBudgetLimit}`),
      {
        id: 'hooks-budget',
        severity: 'warning',
        message: 'Os hooks passam de 20% do context_tokens_est',
        fix: 'Enxugue .harness/hooks/; harness init --force traz os hooks novos, menores (com backup)',
      },
    ),
  ]
}

export async function checkKnowledge(root: string): Promise<Finding[]> {
  const status = await knowledgeStatus(root)
  return whenAny(
    [
      ...(status.glossary ? [] : ['.harness/core/glossary.md']),
      ...(status.mistakes ? [] : ['.harness/memory/mistakes.md']),
    ],
    {
      id: 'empty-knowledge',
      severity: 'info',
      message: 'Conhecimento do projeto ainda vazio',
      fix: 'Para preencher com a IA: /harness:setup no Claude Code',
    },
  )
}
