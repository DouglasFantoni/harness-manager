import { statSync, watch, type FSWatcher } from 'fs'
import { resolve } from 'path'
import { runSync } from './sync.js'
import type { SyncFlags } from './types.js'

const DEBOUNCE_MS = 400

/** Caminhos, relativos a `.harness/`, que o próprio sync grava. */
const GENERATED = [
  /^\.state(\/|$)/,
  /^adapters(\/|$)/,
  /^commands\/generated(\/|$)/,
  /^evolution(\/|$)/,
  /^core\/context\.md$/,
  /(^|\/)_index\.md$/,
  /\.min\.md$/,
]

export function isIgnoredByWatch(filename: string | null): boolean {
  if (!filename) return false
  const normalized = filename.replace(/\\/g, '/')
  return GENERATED.some(re => re.test(normalized))
}

/**
 * No Windows, gravar um arquivo também emite "change" para as pastas acima
 * dele, o que faria o sync disparar a si mesmo. Criar, renomear ou apagar
 * pasta chega como "rename" e continua valendo.
 */
function isDirectoryChange(event: string, path: string): boolean {
  if (event !== 'change') return false
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export interface WatchOptions {
  signal?: AbortSignal
  sync?: typeof runSync
}

/**
 * Watches `.harness/` and re-runs sync on changes (debounced).
 * Changes made during a sync trigger one more run when it finishes.
 */
export async function runSyncWatch(flags: SyncFlags, opts: WatchOptions = {}): Promise<void> {
  const harnessDir = resolve(process.cwd(), '.harness')
  const sync = opts.sync ?? runSync
  let debounce: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | null = null
  let pending: string | null = null
  let stopped = false

  const execute = async (reason: string) => {
    let next: string | null = reason
    while (next !== null && !stopped) {
      console.log(`\n👀 ${next}\n`)
      pending = null
      try {
        await sync(flags)
      } catch (err) {
        console.error(`❌ ${(err as Error).message}`)
      }
      next = pending
    }
  }

  const trigger = (reason: string) => {
    if (running) {
      pending = reason
      return
    }
    running = execute(reason).finally(() => { running = null })
  }

  console.log(`👁️  Watching ${harnessDir}`)
  console.log('   Ctrl+C to stop\n')

  // observa antes do sync inicial: nenhuma edição feita durante ele se perde
  let watcher: FSWatcher
  let watchError: unknown
  try {
    watcher = watch(harnessDir, { recursive: true }, (event, filename) => {
      if (isIgnoredByWatch(filename)) return
      if (filename && isDirectoryChange(event, resolve(harnessDir, filename))) return
      clearTimeout(debounce)
      debounce = setTimeout(() => trigger(`Change detected: ${filename ?? '.harness'}`), DEBOUNCE_MS)
    })
  } catch (err) {
    watchError = err
  }

  trigger('Initial sync')

  if (watchError) {
    const err = watchError
    await running
    if ((err as NodeJS.ErrnoException).code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM') {
      throw new Error('sync --watch precisa de Node 20 ou superior nesta plataforma')
    }
    throw err
  }

  await new Promise<void>((done, fail) => {
    const finish = () => {
      process.removeListener('SIGINT', finish)
      process.removeListener('SIGTERM', finish)
      opts.signal?.removeEventListener('abort', finish)
      console.log('\n👋 Stopped watching.')
      done()
    }
    process.once('SIGINT', finish)
    process.once('SIGTERM', finish)
    opts.signal?.addEventListener('abort', finish)
    watcher!.on('error', fail)
    if (opts.signal?.aborted) finish()
  }).finally(async () => {
    stopped = true
    clearTimeout(debounce)
    watcher!.close()
    await running
  })
}
