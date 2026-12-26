import { createHash } from 'crypto'
import { copyFile, lstat, mkdir, readFile, readlink, realpath, rmdir, unlink, writeFile } from 'fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'path'

/**
 * Único caminho para gravar arquivos gerados. Regra: conteúdo que o harness não
 * consegue provar que gerou não é apagado nem sobrescrito.
 *
 * Estado em `.harness/.state/`:
 * - `generated.json`: hash de cada arquivo (ou bloco) gerado
 * - `backups/<carimbo>/`: cópias feitas antes de regravar algo editado à mão
 */

export type WriteStatus = 'created' | 'updated' | 'unchanged' | 'conflict' | 'removed'

export interface WriteResult {
  path: string
  status: WriteStatus
  backup?: string
  reason?: string
}

export interface LegacyOptions {
  /** Reconhece arquivos gerados por versões anteriores (sem manifesto). */
  isLegacy?: (existing: string) => boolean
}

export interface FileOptions extends LegacyOptions {
  /** Só a parte do conteúdo cuja edição pede cópia de segurança (padrão: tudo). */
  fingerprint?: (content: string) => string
}

interface ManifestEntry {
  sha256: string
  kind: 'file' | 'block'
}

export const STATE_DIR = '.harness/.state'

export const BLOCK_START =
  '<!-- HARNESS:GENERATED:START — gerado por `harness sync`; edite .harness/, não este bloco -->'
export const BLOCK_END = '<!-- HARNESS:GENERATED:END -->'

const START_RE = /^<!-- HARNESS:GENERATED:START\b.*-->\s*$/
const END_RE = /^<!-- HARNESS:GENERATED:END -->\s*$/

export const NOT_OURS = 'arquivo existente não foi gerado pelo harness'
export const EDITED_KEPT = 'gerado pelo harness e depois editado — mantido'

export function hashContent(content: string | Buffer): string {
  let buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8')
  // texto: ignora CRLF x LF (git com autocrlf não pode parecer edição)
  if (!buf.includes(0)) buf = Buffer.from(buf.toString('utf-8').replace(/\r\n/g, '\n'), 'utf-8')
  return createHash('sha256').update(buf).digest('hex')
}

export function toPosix(path: string): string {
  return path.split(sep).join('/')
}

export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** realpath do caminho ou, se ainda não existir, do ancestral existente mais próximo. */
export async function resolveReal(abs: string): Promise<string> {
  let current = abs
  const rest: string[] = []
  let hops = 0
  for (;;) {
    try {
      return resolve(await realpath(current), ...rest)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
      // link pendente: gravar nele criaria o alvo, então o que vale é o alvo
      const link = await readlink(current).catch(() => null)
      if (link !== null) {
        if (++hops > 40) throw new Error(`Links demais em ${abs}`)
        current = await followLink(await resolveReal(dirname(current)), link)
        continue
      }
      const parent = dirname(current)
      if (parent === current) return abs
      rest.unshift(relative(parent, current))
      current = parent
    }
  }
}

/**
 * Alvo de um link, resolvido como o sistema faz: fora do Windows, um `..` sobe a
 * partir do destino do link anterior, não do caminho escrito.
 */
async function followLink(dir: string, link: string): Promise<string> {
  if (process.platform === 'win32') return resolve(dir, link)
  const { root } = parse(link)
  let current = root || dir
  for (const part of link.slice(root.length).split('/')) {
    current = part === '..' ? dirname(await resolveReal(current)) : join(current, part)
  }
  return current
}

/** Falha se gravar em `abs` (seguindo links) sair do projeto. */
export async function assertInsideProject(abs: string, root = process.cwd()): Promise<void> {
  if (!isInside(await resolveReal(root), await resolveReal(abs))) {
    throw new Error(`${toPosix(relative(root, abs))}: o destino (via link) fica fora do projeto — nada foi gravado`)
  }
}

/** `writeFile` para o que não passa pelo OutputWriter. */
export async function safeWrite(
  abs: string,
  content: string | Buffer,
  opts: { root?: string; flag?: string } = {},
): Promise<void> {
  await assertInsideProject(abs, opts.root)
  await mkdir(dirname(abs), { recursive: true })
  await writeFile(abs, content, { flag: opts.flag ?? 'w' })
}

/** True se `abs` é um link que aponta para fora do projeto (não copiar o conteúdo). */
export async function escapesProject(abs: string, root = process.cwd()): Promise<boolean> {
  return !isInside(await resolveReal(root), await resolveReal(abs))
}

export class OutputWriter {
  readonly results: WriteResult[] = []
  private dirty = false
  /** No dry-run, o que o sync gravaria: os adapters leem daqui. */
  private readonly planned = new Map<string, string>()
  private readonly stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('Z', '')

  private constructor(
    private readonly root: string,
    private readonly dryRun: boolean,
    private readonly files: Map<string, ManifestEntry>,
  ) {}

  static async open(projectRoot: string, opts: { dryRun: boolean }): Promise<OutputWriter> {
    const manifestPath = resolve(projectRoot, STATE_DIR, 'generated.json')
    let files = new Map<string, ManifestEntry>()
    try {
      const parsed = JSON.parse(await readFile(manifestPath, 'utf-8'))
      if (!parsed || typeof parsed.files !== 'object') throw new Error('formato inválido')
      files = new Map(Object.entries(parsed.files as Record<string, ManifestEntry>))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`⚠️  ${STATE_DIR}/generated.json inválido — tratado como vazio`)
      }
    }
    return new OutputWriter(projectRoot, opts.dryRun, files)
  }

  /** Conteúdo de um gerado: o planejado (dry-run) ou o que está no disco. */
  async read(abs: string): Promise<string | null> {
    return this.planned.get(abs) ?? (await this.readIfExists(abs))?.toString('utf-8') ?? null
  }

  has(abs: string): boolean {
    return this.planned.has(abs)
  }

  plan(abs: string, content: string | Buffer): void {
    this.planned.set(abs, content.toString())
  }

  isOwned(abs: string): boolean {
    return this.files.has(this.key(abs))
  }

  /** Caminhos absolutos de tudo o que está no manifesto. */
  ownedFiles(): string[] {
    return [...this.files.keys()].map(k => resolve(this.root, k))
  }

  ownedUnder(prefixAbs: string): string[] {
    const prefix = `${this.key(prefixAbs)}/`
    return [...this.files.keys()].filter(k => k.startsWith(prefix)).map(k => resolve(this.root, k))
  }

  async writeFile(
    abs: string,
    content: string | Buffer,
    opts: FileOptions = {},
  ): Promise<WriteResult> {
    const unsafe = await this.unsafeReason(abs)
    if (unsafe) return this.push({ path: abs, status: 'conflict', reason: unsafe })

    const existing = await this.readIfExists(abs)
    const { fingerprint } = opts
    const track = (data: string | Buffer) =>
      hashContent(fingerprint ? fingerprint(data.toString('utf-8')) : data)
    const hash = track(content)

    if (existing === null) {
      await this.put(abs, content)
      this.record(abs, hash, 'file')
      return this.push({ path: abs, status: 'created' })
    }

    if (hashContent(existing) === hashContent(content)) {
      this.record(abs, hash, 'file')
      return this.push({ path: abs, status: 'unchanged' })
    }

    const entry = this.files.get(this.key(abs))
    let backup: string | undefined
    if (entry?.sha256 !== track(existing)) {
      if (!entry && !opts.isLegacy?.(existing.toString('utf-8'))) {
        return this.push({ path: abs, status: 'conflict', reason: NOT_OURS })
      }
      backup = await this.backup(abs)
    }

    await this.put(abs, content)
    this.record(abs, hash, 'file')
    return this.push({ path: abs, status: 'updated', backup })
  }

  /** Para arquivos mesclados com a pessoa: grava se mudou, sem regra de posse. */
  async writeMerged(abs: string, content: string): Promise<WriteResult> {
    const unsafe = await this.unsafeReason(abs)
    if (unsafe) return this.push({ path: abs, status: 'conflict', reason: unsafe })

    const existing = await this.readIfExists(abs)
    if (existing !== null && hashContent(existing) === hashContent(content)) {
      return this.push({ path: abs, status: 'unchanged' })
    }
    await this.put(abs, content)
    return this.push({ path: abs, status: existing === null ? 'created' : 'updated' })
  }

  /** Atualiza só o bloco delimitado; o texto fora dele é da pessoa. */
  async writeBlock(
    abs: string,
    content: string,
    opts: LegacyOptions & { legacyCopy?: string } = {},
  ): Promise<WriteResult> {
    const unsafe = await this.unsafeReason(abs)
    if (unsafe) return this.push({ path: abs, status: 'conflict', reason: unsafe })

    const inner = content
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter(l => !START_RE.test(l) && !END_RE.test(l))
      .join('\n')
      .replace(/\n+$/, '')
    const hash = hashContent(inner)
    const block = `${BLOCK_START}\n${inner}\n${BLOCK_END}`

    const buf = await this.readIfExists(abs)
    if (buf === null) {
      await this.put(abs, `${block}\n`)
      this.record(abs, hash, 'block')
      return this.push({ path: abs, status: 'created' })
    }

    const existing = buf.toString('utf-8')
    const crlf = (existing.match(/\r\n/g)?.length ?? 0)
    const lf = (existing.match(/\n/g)?.length ?? 0) - crlf
    const eol = crlf > lf ? '\r\n' : '\n'
    const withEol = (text: string) => text.replace(/\r\n/g, '\n').replace(/\n/g, eol)

    // divide preservando os fins de linha originais (índices pares = linhas)
    const parts = existing.split(/(\r?\n)/)
    const starts: number[] = []
    const ends: number[] = []
    for (let i = 0; i < parts.length; i += 2) {
      if (START_RE.test(parts[i])) starts.push(i)
      if (END_RE.test(parts[i])) ends.push(i)
    }

    let next: string
    let backup: string | undefined

    if (starts.length || ends.length) {
      if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) {
        return this.push({
          path: abs,
          status: 'conflict',
          reason: 'marcadores HARNESS:GENERATED incompletos, repetidos ou fora de ordem',
        })
      }
      const current = parts.slice(starts[0] + 2, ends[0] - 1).join('')
      const currentHash = hashContent(current)
      if (currentHash === hash) {
        this.record(abs, hash, 'block')
        return this.push({ path: abs, status: 'unchanged' })
      }
      if (this.files.get(this.key(abs))?.sha256 !== currentHash) backup = await this.backup(abs)
      next =
        parts.slice(0, starts[0] + 2).join('') +
        withEol(inner) +
        eol +
        parts.slice(ends[0]).join('')
    } else if (opts.isLegacy?.(existing)) {
      const normalized = existing.replace(/\r\n/g, '\n')
      const copy = opts.legacyCopy?.replace(/\r\n/g, '\n')
      if (copy && normalized.startsWith(copy)) {
        const rest = normalized.slice(copy.length).replace(/^\n+/, '')
        next = withEol(rest ? `${block}\n\n${rest}` : `${block}\n`)
      } else {
        backup = await this.backup(abs)
        next = withEol(`${block}\n`)
      }
    } else {
      const gap = existing === '' ? '' : existing.endsWith('\n') ? eol : eol + eol
      next = existing + gap + withEol(`${block}\n`)
    }

    await this.put(abs, next)
    this.record(abs, hash, 'block')
    return this.push({ path: abs, status: 'updated', backup })
  }

  /** Apaga um arquivo gerado, se continuar igual ao que foi gerado. */
  async removeOwned(abs: string, stopAt = this.root): Promise<WriteResult> {
    const key = this.key(abs)
    const entry = this.files.get(key)
    if (!entry) return { path: abs, status: 'unchanged' }

    // um link no meio do caminho pode levar para a fonte: não seguir
    const unsafe = await this.unsafeReason(abs)
    const existing = unsafe ? null : await this.readIfExists(abs)

    if (unsafe || existing === null || hashContent(existing) !== entry.sha256) {
      this.files.delete(key)
      this.dirty = true
      if (existing === null) return { path: abs, status: 'unchanged' }
      return this.push({
        path: abs,
        status: 'conflict',
        reason: EDITED_KEPT,
      })
    }

    if (!this.dryRun) {
      await unlink(abs)
      for (let dir = dirname(abs); dir !== stopAt && isInside(stopAt, dir); dir = dirname(dir)) {
        try {
          await rmdir(dir)
        } catch {
          break // não está vazia
        }
      }
    }
    this.files.delete(key)
    this.dirty = true
    return this.push({ path: abs, status: 'removed' })
  }

  async removeStale(prefixAbs: string, keep: Set<string>): Promise<WriteResult[]> {
    const out: WriteResult[] = []
    for (const abs of this.ownedUnder(prefixAbs)) {
      if (!keep.has(abs)) out.push(await this.removeOwned(abs, prefixAbs))
    }
    return out
  }

  /** Apaga (com backup) um resíduo antigo que o chamador reconheceu como gerado. */
  async removeLegacy(abs: string): Promise<WriteResult> {
    const unsafe = await this.unsafeReason(abs)
    if (unsafe) return this.push({ path: abs, status: 'conflict', reason: unsafe })
    const backup = await this.backup(abs)
    if (!this.dryRun) {
      await unlink(abs)
      await rmdir(dirname(abs)).catch(() => {})
    }
    if (this.files.delete(this.key(abs))) this.dirty = true
    return this.push({ path: abs, status: 'removed', backup })
  }

  async backup(abs: string): Promise<string> {
    const dest = resolve(this.root, STATE_DIR, 'backups', this.stamp, this.key(abs))
    if (!this.dryRun) {
      await this.ensureStateDir()
      // `backups/` pode ser um link commitado no projeto
      await assertInsideProject(dest, this.root)
      await mkdir(dirname(dest), { recursive: true })
      await copyFile(abs, dest)
    }
    return dest
  }

  /** Registra o arquivo atual como gerado. */
  async adopt(abs: string): Promise<void> {
    const existing = await this.readIfExists(abs)
    if (existing !== null) this.record(abs, hashContent(existing), 'file')
  }

  async save(): Promise<void> {
    if (this.dryRun || !this.dirty) return
    await this.ensureStateDir()
    const files = Object.fromEntries([...this.files].sort(([a], [b]) => a.localeCompare(b)))
    await safeWrite(
      resolve(this.root, STATE_DIR, 'generated.json'),
      JSON.stringify({ version: 1, files }, null, 2) + '\n',
      { root: this.root },
    )
    this.dirty = false
  }

  private async ensureStateDir(): Promise<void> {
    const dir = resolve(this.root, STATE_DIR)
    await assertInsideProject(dir, this.root)
    await mkdir(dir, { recursive: true })
    await writeFile(resolve(dir, '.gitignore'), '*\n', { flag: 'wx' }).catch(err => {
      if (err.code !== 'EEXIST') throw err
    })
  }

  private key(abs: string): string {
    return toPosix(relative(this.root, abs))
  }

  private record(abs: string, sha256: string, kind: ManifestEntry['kind']): void {
    const key = this.key(abs)
    const prev = this.files.get(key)
    if (prev?.sha256 === sha256 && prev.kind === kind) return
    this.files.set(key, { sha256, kind })
    this.dirty = true
  }

  private push(result: WriteResult): WriteResult {
    this.results.push(result)
    return result
  }

  private async put(abs: string, content: string | Buffer): Promise<void> {
    if (this.dryRun) return this.plan(abs, content)
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, content)
  }

  private async readIfExists(abs: string): Promise<Buffer | null> {
    try {
      return await readFile(abs)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      throw err
    }
  }

  private async unsafeReason(abs: string): Promise<string | null> {
    try {
      if ((await lstat(abs)).isDirectory()) return 'o destino é uma pasta'
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOTDIR') return 'há um arquivo no meio do caminho'
      if (code !== 'ENOENT') throw err
    }

    const realRoot = await resolveReal(this.root)
    const real = await resolveReal(abs)
    if (!isInside(realRoot, real)) return 'o destino (via link) fica fora do projeto'

    const harness = resolve(realRoot, '.harness')
    const logicalInHarness = isInside(resolve(this.root, '.harness'), abs)
    if (!logicalInHarness && isInside(harness, real)) {
      return 'o destino (via link) cai dentro de .harness/'
    }
    return null
  }
}

/** Usa o escritor recebido ou abre um só para esta chamada (e salva no fim). */
export async function withWriter<T>(
  projectRoot: string,
  dryRun: boolean,
  writer: OutputWriter | undefined,
  fn: (out: OutputWriter) => Promise<T>,
): Promise<T> {
  if (writer) return fn(writer)
  const own = await OutputWriter.open(projectRoot, { dryRun })
  try {
    return await fn(own)
  } finally {
    await own.save()
  }
}
