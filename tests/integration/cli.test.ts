import { execFile } from 'child_process'
import { mkdtemp, readdir, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { promisify } from 'util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
const run = promisify(execFile)

let root: string
const cli = (...args: string[]) =>
  // pelo node: `node_modules/.bin/tsx` é um script de shell, que o Windows não executa
  run(process.execPath, [join(REPO, 'node_modules/tsx/dist/cli.mjs'), join(REPO, 'src/cli.ts'), ...args], { cwd: root })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-cli-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('cli', () => {
  it('init --help mostra o uso e não cria nada', async () => {
    for (const flag of ['--help', '-h']) {
      expect((await cli('init', flag)).stdout).toContain('AI Harness — usage')
    }
    expect(await readdir(root)).toEqual([])
  }, 20_000)

  it('flag desconhecida falha sem gravar', async () => {
    await expect(cli('init', '--forse')).rejects.toMatchObject({ code: 1 })
    await expect(cli('sync', '--dryrun')).rejects.toMatchObject({ code: 1 })
    await expect(cli('sync', '--only')).rejects.toMatchObject({ code: 1 })
    await expect(cli('doctor', '--fix')).rejects.toMatchObject({ code: 1 })
    expect(await readdir(root)).toEqual([])
  }, 20_000)

  it('doctor sai com 1 e imprime JSON válido quando há erro', async () => {
    const err = await cli('doctor', '--json').then(() => null, e => e)
    expect(err.code).toBe(1)
    expect(JSON.parse(err.stdout).findings[0].id).toBe('harness-missing')
    expect(await readdir(root)).toEqual([])
  }, 20_000)
})
