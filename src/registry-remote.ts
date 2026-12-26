import { readFile } from 'fs/promises'
import { resolve } from 'path'
import type { HarnessConfig, RegistryConfig, RegistryScopeConfig } from './types.js'

export const DEFAULT_SKILLS_BASE_URL =
  'https://raw.githubusercontent.com/DouglasFantoni/harness-manager/main/registry/skills'

export const DEFAULT_RULES_BASE_URL =
  'https://raw.githubusercontent.com/DouglasFantoni/harness-manager/main/registry/rules'

export type { RegistryConfig, RegistryScopeConfig }

export interface PackageRef {
  scope: string | null
  name: string
  raw: string
}

export type SemverCompareKind = 'same' | 'patch' | 'minor' | 'major' | 'unknown'

export interface SemverCompareResult {
  kind: SemverCompareKind
  breaking: boolean
}

function harnessRoot() {
  return resolve(process.cwd(), '.harness')
}

/** Load registry URLs from harness.config.json (with defaults). */
export async function loadRegistryConfig(): Promise<RegistryConfig> {
  try {
    const raw = await readFile(resolve(harnessRoot(), 'harness.config.json'), 'utf-8')
    const config = JSON.parse(raw) as HarnessConfig
    return mergeRegistryDefaults(config.registry)
  } catch {
    return mergeRegistryDefaults(undefined)
  }
}

export function mergeRegistryDefaults(partial?: Partial<RegistryConfig>): RegistryConfig {
  return {
    skills_base_url: partial?.skills_base_url ?? DEFAULT_SKILLS_BASE_URL,
    rules_base_url: partial?.rules_base_url ?? DEFAULT_RULES_BASE_URL,
    manifest_url: partial?.manifest_url,
    scopes: partial?.scopes ?? {},
  }
}

/**
 * Package reference:
 * - `nestjs` → official registry
 * - `@myorg/payroll` → scope registry from harness.config.json
 * - `https://.../SKILL.md` → direct URL
 */
export function parsePackageRef(input: string): PackageRef {
  const raw = input.trim()
  if (isAbsoluteUrl(raw)) {
    return { scope: null, name: localNameFromUrl(raw), raw }
  }

  if (raw.startsWith('@')) {
    const slash = raw.indexOf('/')
    if (slash <= 1 || slash === raw.length - 1) {
      throw new Error(
        `Referência inválida "${raw}". Use @escopo/nome (ex.: @myorg/payroll).`,
      )
    }
    return {
      scope: raw.slice(1, slash),
      name: raw.slice(slash + 1),
      raw,
    }
  }

  return { scope: null, name: raw, raw }
}

/**
 * Nome usado como pasta/arquivo dentro de `.harness/`: um único segmento, sem
 * separador, `..`, `:` (drive ou stream no Windows) nem ponto nas pontas.
 */
export function assertSafeLocalName(name: string): string {
  const ok =
    /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(name) &&
    !name.includes('..') &&
    !name.endsWith('.')
  if (!ok) {
    throw new Error(
      `Nome inválido "${name}": use apenas letras, números, ".", "_" e "-" (sem "/", "\\" ou "..").`,
    )
  }
  return name
}

/** Local install directory name (avoids collisions between scopes). */
export function localInstallName(ref: PackageRef): string {
  return assertSafeLocalName(ref.scope ? `${ref.scope}-${ref.name}` : ref.name)
}

export function resolveSkillUrl(packageRef: string, config: RegistryConfig): string {
  const ref = parsePackageRef(packageRef)
  if (isAbsoluteUrl(ref.raw)) return ref.raw

  const base = resolveSkillsBase(ref, config)
  return joinUrl(base, `${ref.name}/SKILL.md`)
}

export function resolveRulePackUrl(packageRef: string, config: RegistryConfig): string {
  const ref = parsePackageRef(packageRef)
  if (isAbsoluteUrl(ref.raw)) return ref.raw

  const base = resolveRulesBase(ref, config)
  return joinUrl(base, `${ref.name}.md`)
}

/** Optional CHANGELOG next to skill (same folder as SKILL.md). */
export function resolveSkillChangelogUrl(skillSourceUrl: string): string {
  if (!skillSourceUrl.endsWith('/SKILL.md')) return ''
  return skillSourceUrl.replace(/\/SKILL\.md$/, '/CHANGELOG.md')
}

export function resolveRuleChangelogUrl(ruleSourceUrl: string): string {
  if (!ruleSourceUrl.endsWith('.md')) return ''
  return ruleSourceUrl.replace(/\.md$/, '') + '.CHANGELOG.md'
}

function resolveSkillsBase(ref: PackageRef, config: RegistryConfig): string {
  if (!ref.scope) return normalizeBase(config.skills_base_url)
  const scope = config.scopes?.[ref.scope]
  if (!scope?.skills_base_url) {
    throw new Error(
      `Scope "@${ref.scope}" não configurado em harness.config.json → registry.scopes.${ref.scope}.skills_base_url`,
    )
  }
  return normalizeBase(scope.skills_base_url)
}

function resolveRulesBase(ref: PackageRef, config: RegistryConfig): string {
  if (!ref.scope) return normalizeBase(config.rules_base_url)
  const scope = config.scopes?.[ref.scope]
  if (!scope?.rules_base_url) {
    throw new Error(
      `Scope "@${ref.scope}" não configurado em harness.config.json → registry.scopes.${ref.scope}.rules_base_url`,
    )
  }
  return normalizeBase(scope.rules_base_url)
}

export function compareSemver(
  local: string | null | undefined,
  remote: string | null | undefined,
): SemverCompareResult {
  if (!local || !remote) return { kind: 'unknown', breaking: false }
  if (local === remote) return { kind: 'same', breaking: false as const }

  const l = parseSemver(local)
  const r = parseSemver(remote)
  if (!l || !r) return { kind: 'unknown', breaking: false }

  if (r.major > l.major) return { kind: 'major', breaking: true }
  if (r.major === l.major && r.minor > l.minor) return { kind: 'minor', breaking: false }
  if (r.major === l.major && r.minor === l.minor && r.patch > l.patch) {
    return { kind: 'patch', breaking: false }
  }
  return { kind: 'unknown', breaking: false }
}

export function formatSemverWarning(
  packageName: string,
  from: string | undefined,
  to: string | undefined,
  cmp: SemverCompareResult,
): string | null {
  if (cmp.kind !== 'major' || !from || !to) return null
  return (
    `⚠️  ${packageName}: atualização MAJOR (${from} → ${to}) — pode conter breaking changes. ` +
    `Veja CHANGELOG na registry e registry/VERSIONING.md.`
  )
}

const GITHUB_HOSTS = new Set(['github.com', 'raw.githubusercontent.com', 'api.github.com'])
const MAX_REDIRECTS = 5

/** A URL está sob a base? Compara origem e caminho, nunca o texto cru. */
export function isUnderBase(url: string, base: string): boolean {
  try {
    const u = new URL(url)
    const b = new URL(base)
    if (u.origin !== b.origin || u.username || u.password || b.username || b.password) return false
    const path = b.pathname.replace(/\/+$/, '')
    return u.pathname === path || u.pathname.startsWith(`${path}/`)
  } catch {
    return false
  }
}

export interface AuthOptions {
  config: RegistryConfig
  scope?: string | null
  /** Limite para a busca inteira, redirecionamentos incluídos. */
  timeoutMs?: number
}

const FETCH_TIMEOUT_MS = 30_000
const MAX_BYTES = 1_000_000

/**
 * `token_env` vem do config do projeto, que pode ser de outra pessoa: sem este
 * filtro ele mandaria qualquer segredo do ambiente para o host que escolher.
 */
export function isAllowedTokenEnv(name: string): boolean {
  const allowed = (process.env.HARNESS_ALLOWED_TOKEN_ENVS ?? '').split(',').map(s => s.trim())
  return name.startsWith('HARNESS_') || allowed.includes(name)
}

function allowedTokenEnv(name: string): boolean {
  if (isAllowedTokenEnv(name)) return true
  console.warn(
    `⚠️  token_env "${name}" ignorado: use um nome começado por HARNESS_ ou declare-o em HARNESS_ALLOWED_TOKEN_ENVS`,
  )
  return false
}

/** Cada token só vai para o seu destino, e apenas por HTTPS. */
export function resolveAuthToken(url: string, opts: AuthOptions): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined

  const { config } = opts
  const under = (bases: Array<string | undefined>) => bases.some(b => b && isUnderBase(url, b))

  const scope = opts.scope ? config.scopes?.[opts.scope] : undefined
  if (scope?.token_env && process.env[scope.token_env] && allowedTokenEnv(scope.token_env) &&
      under([scope.skills_base_url, scope.rules_base_url])) {
    return process.env[scope.token_env]
  }

  const configured = [
    config.skills_base_url,
    config.rules_base_url,
    config.manifest_url,
    ...Object.values(config.scopes ?? {}).flatMap(s => [s.skills_base_url, s.rules_base_url]),
  ]
  if (process.env.HARNESS_REGISTRY_TOKEN && under(configured)) {
    return process.env.HARNESS_REGISTRY_TOKEN
  }

  if (GITHUB_HOSTS.has(parsed.hostname) && !parsed.port) return process.env.GITHUB_TOKEN || undefined
  return undefined
}

export async function fetchRegistryText(url: string, opts: AuthOptions): Promise<string> {
  let current = url
  const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS
  const signal = AbortSignal.timeout(timeoutMs)
  if (/^http:/i.test(current)) {
    console.warn(`⚠️  ${current}: sem HTTPS — nenhum token é enviado`)
  }

  // redirecionamento manual: o token é recalculado a cada destino
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const headers: Record<string, string> = {
      Accept: 'text/plain, text/markdown, application/json, */*',
    }
    const token = resolveAuthToken(current, opts)
    if (token) headers.Authorization = `Bearer ${token}`

    // sem limite, um servidor mudo deixa o skill-sync (e o CI) parado para sempre
    let res: Response
    try {
      res = await fetch(current, { headers, redirect: 'manual', signal })
    } catch (err) {
      if (signal.aborted) throw new Error(`Sem resposta em ${timeoutMs / 1000}s — ${current}`)
      throw err
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location) throw new Error(`HTTP ${res.status} sem Location — ${current}`)
      const next = new URL(location, current)
      if (next.protocol !== 'https:' && next.protocol !== 'http:') {
        throw new Error(`Redirecionamento para ${next.protocol} recusado — ${current}`)
      }
      if (next.protocol !== 'https:' && /^https:/i.test(current)) {
        throw new Error(`Redirecionamento de HTTPS para ${next.protocol} recusado — ${current}`)
      }
      current = next.href
      continue
    }

    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? token
            ? ' — o token enviado não tem acesso'
            : ' — nenhum token foi enviado: HARNESS_REGISTRY_TOKEN e token_env só valem para as URLs ' +
              'configuradas em registry, GITHUB_TOKEN só para hosts do GitHub, sempre por HTTPS'
          : ''
      throw new Error(`HTTP ${res.status} — ${current}${hint}`)
    }
    const body = await res.text()
    if (body.length > MAX_BYTES) throw new Error(`Resposta grande demais — ${current}`)
    if (!body.trim() || /^\s*<(!doctype|html)/i.test(body)) {
      throw new Error(`Resposta vazia ou em HTML, nada foi alterado — ${current}`)
    }
    return body
  }
  throw new Error(`Redirecionamentos demais — ${url}`)
}

function parseSemver(v: string): { major: number; minor: number; patch: number } | null {
  const m = v.trim().match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!m) return null
  return { major: +m[1], minor: +m[2], patch: +m[3] }
}

function isAbsoluteUrl(s: string): boolean {
  return /^https?:\/\//i.test(s)
}

function normalizeBase(base: string): string {
  return base.replace(/\/+$/, '')
}

function joinUrl(base: string, path: string): string {
  return `${normalizeBase(base)}/${path.replace(/^\/+/, '')}`
}

function localNameFromUrl(url: string): string {
  try {
    const u = new URL(url)
    const parts = u.pathname.split('/').filter(Boolean)
    const skillIdx = parts.lastIndexOf('SKILL.md')
    if (skillIdx > 0) return parts[skillIdx - 1]!
    const file = parts[parts.length - 1]
    if (file?.endsWith('.md')) return file.replace(/\.md$/, '')
    return parts[parts.length - 1] ?? 'custom'
  } catch {
    return 'custom'
  }
}
