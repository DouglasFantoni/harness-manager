import { assertKnownFlags } from '../cli-args.js'
import { diagnose, type DoctorReport, type Severity } from '../doctor/index.js'

const TITLES: Record<Severity, string> = {
  error: '❌ Erros',
  warning: '⚠️  Avisos',
  info: 'ℹ️  Informações',
}
const MAX_PATHS = 8

export function formatDoctorReport(report: DoctorReport): string {
  const lines = ['🩺 harness doctor', '']

  for (const severity of ['error', 'warning', 'info'] as const) {
    const group = report.findings.filter(f => f.severity === severity)
    if (!group.length) continue
    lines.push(`${TITLES[severity]} (${group.length})`, '')
    for (const f of group) {
      lines.push(`   ${f.message} [${f.id}]`)
      const paths = f.paths ?? []
      // com um item a mais, a linha "e mais 1" não economizaria nada
      const shown = paths.length > MAX_PATHS + 1 ? paths.slice(0, MAX_PATHS) : paths
      shown.forEach(p => lines.push(`     • ${p}`))
      if (shown.length < paths.length) lines.push(`     • ... e mais ${paths.length - shown.length} (veja com --json)`)
      lines.push(`     → ${f.fix}`, '')
    }
  }

  const { errors, warnings, infos } = report.summary
  lines.push(errors || warnings
    ? `Erros: ${errors} · Avisos: ${warnings} · Informações: ${infos}`
    : '✅ Nenhum problema encontrado')
  return lines.join('\n')
}

/** Somente leitura. Sai com 1 se houver erro (ou aviso, com --strict). */
export async function runDoctor(args: string[]): Promise<void> {
  assertKnownFlags(args, ['--json', '--strict'])
  const report = await diagnose()
  console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : formatDoctorReport(report))

  const failed = report.summary.errors > 0 || (args.includes('--strict') && report.summary.warnings > 0)
  if (failed) process.exitCode = 1
}
