import { lstat, mkdir, readdir, readFile, readlink, rmdir, symlink, unlink } from 'fs/promises'
import { dirname, join, relative, resolve } from 'path'
import {
  hashContent,
  isInside,
  OutputWriter,
  resolveReal,
  toPosix,
  withWriter,
} from './safe-write.js'
import { escapesProject } from './safe-write.js'

export type LinkStrategy = 'symlink' | 'copy'

/** Motivos em que a pasta de destino inteira é recusada. */
export const LEADS_INTO_SOURCE = 'o caminho leva para dentro da fonte das skills'
export const LEADS_OUTSIDE = 'o caminho leva para fora do projeto'

export interface SkillsLinkResult {
  /** Caminho absoluto da entrada `<destino>/<skill>` (ou da pasta, se for sobre ela). */
  target: string
  strategy: LinkStrategy
  action: 'created' | 'updated' | 'unchanged' | 'removed' | 'conflict'
  reason?: string
  /** Entrada criada pelo harness, que pode ir para o .gitignore. */
  ignorable?: boolean
}

/**
 * Detects the best link strategy for the current platform.
 * - Linux, macOS, WSL → symlink (zero maintenance, always in sync)
 * - Windows native    → copy   (symlinks require admin / Developer Mode)
 */
export function detectStrategy(): LinkStrategy {
  const isWindows = process.platform === 'win32'
  const isWsl = !!process.env.WSL_DISTRO_NAME
  return isWindows && !isWsl ? 'copy' : 'symlink'
}

/** O destino não pode ser a fonte, estar dentro dela nem contê-la. */
export function assertTargetsOutsideSource(root: string, source: string, targets: string[]): void {
  const src = resolve(root, source)
  for (const target of targets) {
    const abs = resolve(root, target)
    if (isInside(src, abs) || isInside(abs, src)) {
      throw new Error(`skills.targets: "${target}" se sobrepõe à fonte "${source}"`)
    }
  }
}

async function lstatIfExists(path: string) {
  try {
    return await lstat(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** Caminhos relativos de todos os arquivos de uma pasta. */
async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? join(prefix, e.name) : e.name
    if (e.isSymbolicLink() && await escapesProject(join(dir, rel))) {
      console.warn(`⚠️  ${join(dir, rel)}: link para fora do projeto — não copiado`)
    } else if (e.isDirectory()) out.push(...(await listFiles(dir, rel)))
    else out.push(rel)
  }
  return out
}

async function listSkills(source: string): Promise<string[]> {
  const names: string[] = []
  for (const e of await readdir(source, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === '_template' || e.name === '_harness') continue
    if (await lstatIfExists(join(source, e.name, 'SKILL.md'))) names.push(e.name)
  }
  return names.sort()
}

/** Cópia integral da pasta de skills feita por versões antigas (Windows). */
async function isOldFullCopy(targetDir: string): Promise<boolean> {
  if (!(await lstatIfExists(join(targetDir, 'index.json')))) return false
  const index = await readFile(join(targetDir, '_index.md'), 'utf-8').catch(() => '')
  return index.startsWith('# Skills Registry')
}

async function isIdentical(src: string, dest: string): Promise<boolean> {
  const [a, b] = await Promise.all([listFiles(src), listFiles(dest)])
  if (a.length !== b.length) return false
  const set = new Set(b)
  for (const rel of a) {
    if (!set.has(rel)) return false
    const [x, y] = await Promise.all([readFile(join(src, rel)), readFile(join(dest, rel))])
    if (hashContent(x) !== hashContent(y)) return false
  }
  return true
}

/**
 * Entrega cada skill da fonte a cada pasta de destino, sem mover nem apagar o
 * que já existe lá: um link por skill (ou cópia, no Windows nativo).
 * Um link antigo da pasta inteira apontando para a fonte é mantido.
 */
export async function linkSkills(opts: {
  projectRoot: string
  /** Relative to projectRoot — e.g. '.harness/skills' */
  source: string
  /** Relative to projectRoot — e.g. ['.claude/skills', '.cursor/skills'] */
  targets: string[]
  dryRun: boolean
  strategy?: LinkStrategy
  writer?: OutputWriter
}): Promise<SkillsLinkResult[]> {
  const { projectRoot, source, targets, dryRun } = opts
  const strategy = opts.strategy ?? detectStrategy()
  const sourceAbs = resolve(projectRoot, source)

  assertTargetsOutsideSource(projectRoot, source, targets)
  if (!(await lstatIfExists(sourceAbs))) {
    throw new Error(`Pasta de skills não encontrada: ${source} (skills.source)`)
  }
  const skills = await listSkills(sourceAbs)
  const realSource = await resolveReal(sourceAbs)
  const realRoot = await resolveReal(projectRoot)

  return withWriter(projectRoot, dryRun, opts.writer, async out => {
    const results: SkillsLinkResult[] = []
    for (const target of targets) {
      await linkTarget(resolve(projectRoot, target), out, results)
    }
    return results
  })

  async function linkTarget(
    targetAbs: string,
    out: OutputWriter,
    results: SkillsLinkResult[],
  ): Promise<void> {
    const add = (
      path: string,
      action: SkillsLinkResult['action'],
      extra: Partial<SkillsLinkResult> = {},
    ) => results.push({ target: path, strategy, action, ...extra })

    const st = await lstatIfExists(targetAbs)
    if (st?.isSymbolicLink()) {
      if ((await resolveReal(targetAbs)) === realSource) add(targetAbs, 'unchanged')
      else add(targetAbs, 'conflict', { reason: 'é um link para outro lugar' })
      return
    }
    if (st && !st.isDirectory()) {
      add(targetAbs, 'conflict', { reason: 'é um arquivo, não uma pasta' })
      return
    }
    const realTarget = await resolveReal(targetAbs)
    if (isInside(realSource, realTarget)) {
      add(targetAbs, 'conflict', { reason: LEADS_INTO_SOURCE })
      return
    }
    // ex.: `.cursor` é um link para fora — os links por skill seriam criados lá
    if (!isInside(realRoot, realTarget)) {
      add(targetAbs, 'conflict', { reason: LEADS_OUTSIDE })
      return
    }
    if (!st && !dryRun) await mkdir(targetAbs, { recursive: true })

    const oldCopy = st ? await isOldFullCopy(targetAbs) : false

    for (const name of skills) {
      await linkOne(name, join(targetAbs, name), out, add, oldCopy)
    }
    if (st) await cleanup(targetAbs, out, add)
  }

  async function linkOne(
    name: string,
    dest: string,
    out: OutputWriter,
    add: (p: string, a: SkillsLinkResult['action'], e?: Partial<SkillsLinkResult>) => void,
    oldCopy: boolean,
  ): Promise<void> {
    const src = join(sourceAbs, name)
    const st = await lstatIfExists(dest)

    if (!st) {
      if (strategy === 'symlink') {
        try {
          if (!dryRun) {
            // relativo aos caminhos reais, para o projeto continuar portátil
            const from = await resolveReal(dirname(dest))
            await symlink(relative(from, join(realSource, name)), dest, 'dir')
          }
          add(dest, 'created', { ignorable: true })
          return
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code ?? ''
          if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(code)) throw err
        }
      }
      await copySkill(src, dest, out, add, 'created')
      return
    }

    if (st.isSymbolicLink()) {
      if ((await resolveReal(dest)) === join(realSource, name)) {
        add(dest, 'unchanged', { ignorable: true })
      } else {
        add(dest, 'conflict', { reason: 'é um link para outro lugar' })
      }
      return
    }

    if (st.isDirectory()) {
      // cópia nossa (vale também para um repo usado em Windows e WSL)
      if (out.ownedUnder(dest).length > 0) {
        await copySkill(src, dest, out, add, 'updated')
        return
      }
      if (await isIdentical(src, dest)) {
        for (const rel of await listFiles(dest)) await out.adopt(join(dest, rel))
        add(dest, 'unchanged')
        return
      }
      if (oldCopy) {
        await copySkill(src, dest, out, add, 'updated', () => true)
        return
      }
    }

    add(dest, 'conflict', { reason: `já existe uma skill sua com o nome "${name}"` })
  }

  async function copySkill(
    src: string,
    dest: string,
    out: OutputWriter,
    add: (p: string, a: SkillsLinkResult['action'], e?: Partial<SkillsLinkResult>) => void,
    action: 'created' | 'updated',
    isLegacy?: () => boolean,
  ): Promise<void> {
    const keep = new Set<string>()
    const statuses: string[] = []
    for (const rel of await listFiles(src)) {
      const path = join(dest, rel)
      keep.add(path)
      const r = await out.writeFile(path, await readFile(join(src, rel)), { isLegacy })
      statuses.push(r.status)
    }
    const removed = await out.removeStale(dest, keep)
    if (statuses.includes('conflict')) {
      add(dest, 'conflict', { reason: 'há arquivos seus com o mesmo nome', ignorable: false })
      return
    }
    const changed = removed.length > 0 || statuses.some(s => s !== 'unchanged')
    add(dest, changed ? action : 'unchanged', { ignorable: true })
  }

  /** Só remove o que o harness criou para skills que não existem mais. */
  async function cleanup(
    targetAbs: string,
    out: OutputWriter,
    add: (p: string, a: SkillsLinkResult['action']) => void,
  ): Promise<void> {
    for (const e of await readdir(targetAbs, { withFileTypes: true })) {
      if (!e.isSymbolicLink() || skills.includes(e.name)) continue
      const dest = join(targetAbs, e.name)
      const pointsTo = resolve(await resolveReal(targetAbs), await readlink(dest))
      if (!isInside(realSource, pointsTo)) continue
      // link quebrado ou para algo que não é mais uma skill (ex.: sem SKILL.md)
      if (await lstatIfExists(join(pointsTo, 'SKILL.md'))) continue
      if (!dryRun) await unlink(dest)
      add(dest, 'removed')
    }

    const copied = new Set(
      out.ownedUnder(targetAbs)
        .map(p => relative(targetAbs, p).split(/[\\/]/))
        .filter(parts => parts.length === 2 && parts[1] === 'SKILL.md')
        .map(parts => parts[0]),
    )
    for (const name of copied) {
      if (skills.includes(name) || name === '_harness') continue
      const removed = await out.removeStale(join(targetAbs, name), new Set())
      if (!removed.some(r => r.status === 'removed')) continue
      if (!dryRun) await rmdir(join(targetAbs, name)).catch(() => {}) // fica se sobrou algo seu
      add(join(targetAbs, name), 'removed')
    }
  }
}

const ACTION_LABELS: Record<SkillsLinkResult['action'], string> = {
  created: 'criado',
  updated: 'atualizado',
  unchanged: 'sem mudança',
  removed: 'removido',
  conflict: 'não alterado',
}

export function printLinkResults(root: string, results: SkillsLinkResult[], dryRun: boolean): void {
  const strategy = results[0]?.strategy ?? detectStrategy()
  console.log(`${dryRun ? '🔍' : '🔗'} skills (${strategy}):`)
  for (const r of results) {
    const reason = r.reason ? `: ${r.reason}` : ''
    console.log(`   → ${relative(root, r.target)} [${ACTION_LABELS[r.action]}${reason}]`)
  }
  console.log()
}

/** Linhas de .gitignore das entradas criadas pelo harness (nunca a pasta inteira). */
export function linkIgnoreEntries(root: string, results: SkillsLinkResult[]): string[] {
  return results
    .filter(r => r.ignorable && r.action !== 'removed' && r.action !== 'conflict')
    .map(r => toPosix(relative(root, r.target)))
}
