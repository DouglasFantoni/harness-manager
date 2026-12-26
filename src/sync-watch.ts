import { watch, type FSWatcher } from 'fs'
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

  trigger('Initial sync')

  let watcher: FSWatcher
  try {
    watcher = watch(harnessDir, { recursive: true }, (_event, filename) => {
      if (isIgnoredByWatch(filename)) return
      clearTimeout(debounce)
      debounce = setTimeout(() => trigger(`Change detected: ${filename ?? '.harness'}`), DEBOUNCE_MS)
    })
  } catch (err) {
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
    watcher.on('error', fail)
    if (opts.signal?.aborted) finish()
  }).finally(async () => {
    stopped = true
    clearTimeout(debounce)
    watcher.close()
    await running
  })
}
