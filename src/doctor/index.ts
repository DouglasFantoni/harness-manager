import { access } from 'fs/promises'
import { resolve } from 'path'
import { loadConfig } from '../config.js'
import { OutputWriter } from '../safe-write.js'
import { syncWithReport } from '../sync.js'
import {
  checkBudget,
  checkContextImport,
  checkDependencies,
  checkExternalSources,
  checkJsonFiles,
  checkKnowledge,
  checkLeftovers,
  checkLinks,
  checkMissingFiles,
  checkProjectPaths,
  checkRegistryUrls,
  checkSyncPlan,
  checkTools,
} from './checks.js'

/**
 * - error: risco de segurança, ou o sync falha / não consegue atualizar algo
 * - warning: funciona, mas incompleto, desatualizado ou com sobra antiga
 * - info: não exige ação
 */
export type Severity = 'error' | 'warning' | 'info'

export interface Finding {
  /** Identificador estável, para filtrar no CI. */
  id: string
  severity: Severity
  message: string
  /** Como resolver. */
  fix: string
  /** Caminhos relativos à raiz (alguns com o motivo depois de `: `). */
  paths?: string[]
}

export interface DoctorReport {
  /** Sem erros (avisos não contam). */
  ok: boolean
  summary: { errors: number; warnings: number; infos: number }
  findings: Finding[]
}

const ORDER: Severity[] = ['error', 'warning', 'info']

/** O sync e o loadConfig imprimem; aqui só interessa o resultado. */
async function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const { log, warn, error } = console
  console.log = console.warn = console.error = () => {}
  try {
    return await fn()
  } finally {
    Object.assign(console, { log, warn, error })
  }
}

/** Diagnostica a instalação em `process.cwd()`. Não grava nada nem usa a rede. */
export async function diagnose(): Promise<DoctorReport> {
  const root = process.cwd()
  const findings: Finding[] = []

  const installed = await access(resolve(root, '.harness')).then(() => true, () => false)
  if (!installed) {
    findings.push({
      id: 'harness-missing',
      severity: 'error',
      message: 'Não há .harness/ nesta pasta',
      fix: 'Rode na raiz do projeto ou, se ainda não instalou: harness init',
    })
    findings.push(...(await checkDependencies(root)))
    return toReport(findings)
  }

  findings.push(...(await checkJsonFiles(root)))
  const readable = !findings.some(f => f.severity === 'error')

  const loaded = readable
    ? await quiet(loadConfig).catch((err: Error) => {
        findings.push({
          id: 'invalid-config',
          severity: 'error',
          message: err.message,
          fix: 'Corrija o arquivo; o sync não roda enquanto isso',
        })
        return null
      })
    : null

  const project = loaded?.project
  findings.push(...(await checkDependencies(root, [
    ...(project?.structure?.apps ?? []),
    ...(project?.structure?.packages ?? []),
  ])))
  if (!loaded || !project) return toReport(findings)
  const { config } = loaded

  // posse antes do plano: o dry-run também registra em memória o que geraria
  const owned = new Set((await quiet(() => OutputWriter.open(root, { dryRun: true }))).ownedFiles())

  const plan = await quiet(() => syncWithReport({ dryRun: true, forceContext: false }))
    .catch((err: Error) => {
      findings.push({
        id: 'sync-fails',
        severity: 'error',
        message: `O harness sync falharia: ${err.message}`,
        fix: 'Corrija a causa acima e rode o doctor de novo',
      })
      return null
    })

  const run = async (name: string, check: () => Finding[] | Promise<Finding[]>) => {
    try {
      findings.push(...(await check()))
    } catch (err) {
      findings.push({
        id: 'check-failed',
        severity: 'error',
        message: `A verificação "${name}" falhou: ${(err as Error).message}`,
        fix: 'Confira o formato dos arquivos em .harness/; se estiver certo, é um bug do harness',
      })
    }
  }

  await run('registry', () => checkRegistryUrls(root, config))
  await run('ferramentas', () => checkTools(config))
  await run('arquivos registrados', () => checkMissingFiles(root, config))
  await run('caminhos do projeto', () => checkProjectPaths(root, project))
  await run('import do contexto', () => checkContextImport(root, config))
  await run('links', () => checkLinks(root, config, plan))
  await run('links para fora', () => checkExternalSources(root))
  await run('conhecimento', () => checkKnowledge(root))
  if (plan) {
    await run('plano do sync', () => quiet(() => checkSyncPlan(root, plan, owned)))
    await run('sobras', () => quiet(() => checkLeftovers(root, config, plan, owned)))
    await run('orçamento', () => quiet(() => checkBudget(config, plan)))
  }
  return toReport(findings)
}

function toReport(all: Finding[]): DoctorReport {
  // o mesmo id vindo de duas verificações vira um achado só
  const byId = new Map<string, Finding>()
  for (const f of all) {
    const same = f.id === 'check-failed' ? undefined : byId.get(f.id)
    if (same?.paths && f.paths) same.paths = [...new Set([...same.paths, ...f.paths])].sort()
    else byId.set(f.id === 'check-failed' ? `${f.id}:${f.message}` : f.id, { ...f })
  }
  const findings = [...byId.values()]
  const count = (s: Severity) => findings.filter(f => f.severity === s).length
  return {
    ok: count('error') === 0,
    summary: { errors: count('error'), warnings: count('warning'), infos: count('info') },
    findings: [...findings].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity)),
  }
}
