import type { ProjectDetails } from './types.js'

const warned = new Set<string>()

/** Só estas raízes são do project-details.json; o resto (ex.: `${{ secrets.X }}`) não é nosso. */
const PROJECT_ROOTS = new Set(['commands', 'project', 'structure', 'conventions', 'context_hints'])

const missingPaths = new Set<string>()

/**
 * Resolve {{placeholders}} nos templates usando project-details.json.
 * Suporta caminhos aninhados: {{commands.lint}}, {{project.name}}, etc.
 *
 * `missing: 'keep'` (padrão) mantém o placeholder sem valor; `'label'`, usado
 * nos arquivos gerados, troca por um texto legível.
 */
export function resolvePlaceholders(
  template: string,
  project: ProjectDetails,
  opts: { missing?: 'keep' | 'label' } = {},
): string {
  const label = opts.missing === 'label'
  return template.replace(/\{\{([^}]+)\}\}/g, (match, raw: string) => {
    const path = raw.trim()
    if (label && !PROJECT_ROOTS.has(path.split('.')[0])) return match
    const value = getPath(project, path)
    if (value === undefined || value === '') {
      if (label) {
        missingPaths.add(path)
        return `${path.split('.').pop()} (não configurado)`
      }
      if (!warned.has(match)) {
        console.warn(`⚠️  Placeholder não resolvido: ${match}`)
        warned.add(match)
      }
      return match
    }
    return Array.isArray(value) ? value.join(', ') : String(value)
  })
}

export function missingPlaceholders(): string[] {
  return [...missingPaths]
}

export function resetWarnings(): void {
  warned.clear()
  missingPaths.clear()
}

function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object') {
      return (acc as Record<string, unknown>)[key]
    }
    return undefined
  }, obj)
}
