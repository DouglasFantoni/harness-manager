import { mkdir, readdir, readFile, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import { hashContent, OutputWriter, toPosix } from './safe-write.js'
import { safeWrite } from './safe-write.js'

/** O que o projeto acumula: `init --force` nunca troca o que já existe aqui. */
const PRESERVE = ['core/', 'memory/', 'evolution/', 'specs/', 'harness.config.json', 'project-details.json']

/** Índices mantidos: só entradas novas do scaffold são acrescentadas. */
const MERGED_INDEXES: Record<string, string> = {
  'commands/index.json': 'commands',
  'hooks/index.json': 'hooks',
  'skills/index.json': 'skills',
}

export interface ScaffoldCopyResult {
  created: string[]
  updated: string[]
  preserved: string[]
  backupDir?: string
}

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? join(prefix, e.name) : e.name
    if (e.isDirectory()) out.push(...(await listFiles(dir, rel)))
    else out.push(rel)
  }
  return out
}

async function readIfExists(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

function mergeIndex(existing: string, incoming: string, key: string, path: string): string | null {
  let current: Record<string, unknown>
  try {
    current = JSON.parse(existing)
    if (!Array.isArray(current[key])) throw new Error('lista ausente')
  } catch {
    throw new Error(`.harness/${path} inválido — corrija antes de rodar init --force`)
  }
  const items = current[key] as Array<{ name: string }>
  const known = new Set(items.map(i => i.name))
  const missing = (JSON.parse(incoming)[key] as Array<{ name: string }>).filter(i => !known.has(i.name))
  if (!missing.length) return null
  items.push(...missing)
  return JSON.stringify(current, null, 2) + '\n'
}

/** Copia o scaffold arquivo a arquivo, sem destruir o que é do projeto. */
export async function copyScaffold(
  scaffoldDir: string,
  harnessDir: string,
  writer: OutputWriter,
): Promise<ScaffoldCopyResult> {
  const result: ScaffoldCopyResult = { created: [], updated: [], preserved: [] }
  const writes: Array<{ dest: string; content: Buffer | string; backup: boolean; rel: string }> = []

  // planeja tudo antes de gravar: um índice inválido não deixa o init pela metade
  for (const file of await listFiles(scaffoldDir)) {
    const rel = toPosix(file)
    if (rel === 'project-details.json') continue
    const dest = resolve(harnessDir, file)
    const incoming = await readFile(join(scaffoldDir, file))
    const existing = await readIfExists(dest)

    if (existing === null) {
      writes.push({ dest, content: incoming, backup: false, rel })
      continue
    }
    if (hashContent(existing) === hashContent(incoming)) continue

    if (MERGED_INDEXES[rel]) {
      const merged = mergeIndex(existing.toString('utf-8'), incoming.toString('utf-8'), MERGED_INDEXES[rel], rel)
      if (merged) writes.push({ dest, content: merged, backup: true, rel })
      else result.preserved.push(rel)
    } else if (PRESERVE.some(p => (p.endsWith('/') ? rel.startsWith(p) : rel === p))) {
      result.preserved.push(rel)
    } else if (!rel.endsWith('_index.md')) { // _index.md é regenerado pelo sync
      writes.push({ dest, content: incoming, backup: true, rel })
    }
  }

  for (const { dest, content, backup, rel } of writes) {
    if (backup) {
      const copy = await writer.backup(dest)
      result.backupDir ??= copy.slice(0, copy.length - (`.harness/${rel}`).length - 1)
      result.updated.push(rel)
    } else {
      result.created.push(rel)
    }
    await safeWrite(dest, content, { root: resolve(harnessDir, '..') })
    if (rel.endsWith('_index.md')) await writer.adopt(dest)
  }

  return result
}
