import { lstat, readdir, realpath, stat } from 'fs/promises'
import { relative, resolve } from 'path'
import { escapesProject, toPosix } from './safe-write.js'
import type { Registry } from './types.js'

/** Fontes cujo texto vai para os arquivos gerados. Skills têm proteção própria (não são copiadas). */
const EMBEDDED = [
  '.harness/core/rules.md',
  '.harness/core/rules',
  '.harness/core/context.md',
  '.harness/core/glossary.md',
  '.harness/commands',
  '.harness/hooks',
  '.harness/project-details.json',
]

/**
 * Fontes que são (ou passam por) link para fora do projeto. Continuam valendo,
 * porque há quem compartilhe regras assim; quem chama só avisa.
 */
export async function findExternalSources(
  root: string,
  registry?: Pick<Registry, 'commands' | 'hooks'>,
): Promise<string[]> {
  const found = new Set<string>()
  // link quebrado ou em laço não entra em nenhum gerado
  const escapes = (path: string) => escapesProject(path, root).catch(() => false)

  const visited = new Set<string>()
  const realRoot = await realpath(root)

  async function walk(path: string): Promise<void> {
    const st = await lstat(path).catch(() => null)
    if (!st) return
    if (await escapes(path)) {
      found.add(toPosix(relative(root, path)))
      return
    }
    // o sync lê através de links internos, então eles também são percorridos
    if (!(await stat(path).catch(() => null))?.isDirectory()) return
    const real = await realpath(path).catch(() => null)
    // cada pasta uma vez (laços); um link para a raiz não leva a varrer o projeto todo
    if (!real || visited.has(real) || real === realRoot) return
    visited.add(real)
    // pasta sem permissão (ex.: volume de outro usuário) é pulada: o sync não a lê
    for (const name of await readdir(path).catch(() => [])) {
      if (name !== 'node_modules' && name !== '.git') await walk(resolve(path, name))
    }
  }

  for (const source of EMBEDDED) await walk(resolve(root, source))

  // o index.json também pode apontar para fora (`../..`) ou passar por uma pasta linkada
  const registered = [
    ...(registry?.commands ?? []).map(c => resolve(root, '.harness/commands', c.file)),
    ...(registry?.hooks ?? []).map(h => resolve(root, '.harness/hooks', h.file)),
  ]
  for (const path of registered) {
    const rel = toPosix(relative(root, path))
    const covered = [...found].some(f => rel === f || rel.startsWith(`${f}/`))
    if (!covered && await lstat(path).catch(() => null) && await escapes(path)) found.add(rel)
  }
  return [...found].sort()
}
