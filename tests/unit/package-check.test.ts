import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runInit } from '../../src/commands/init.js'
import { findThirdPartyHarnessDep, runsThirdPartyHarness } from '../../src/package-check.js'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..')
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'harness-pkg-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

async function setPkg(version: string) {
  await writeFile(join(root, 'package.json'), JSON.stringify({ devDependencies: { '@ai-harness/cli': version } }))
}

describe('pacote de terceiro', () => {
  it('avisa para versão do registry, não para instalação local', async () => {
    await setPkg('latest')
    expect(await findThirdPartyHarnessDep(root)).toEqual(['@ai-harness/cli@latest (devDependencies)'])
    for (const ok of ['file:../x.tgz', 'workspace:*', 'github:DouglasFantoni/harness-manager']) {
      await setPkg(ok)
      expect(await findThirdPartyHarnessDep(root)).toEqual([])
    }
  })

  it('reconhece comandos que baixam o pacote do npm', () => {
    const run = (runner: string, rest: string) => runsThirdPartyHarness(`${runner} ${rest}`)
    for (const rest of ['harness sync', '-y harness', '@ai-harness/cli@latest init', 'harness-manager']) {
      expect(run('npx', rest), rest).toBe(true)
    }
    expect(run('pnpm dlx', 'harness')).toBe(true)
    for (const rest of ['harness-outro', '--no-install harness', 'eslint harness', '-p ./x.tgz harness']) {
      expect(run('npx', rest), rest).toBe(false)
    }
    expect(runsThirdPartyHarness('pnpm exec harness sync')).toBe(false)
    // instalado localmente: só o dlx ignora a cópia local
    expect(runsThirdPartyHarness(['npx', 'harness'].join(' '), true)).toBe(false)
    expect(runsThirdPartyHarness('pnpm dlx harness', true)).toBe(true)
  })

  it('init não altera o package.json', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(root)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const original = '{"name":"x",\t"scripts":{}}'
    await writeFile(join(root, 'package.json'), original)
    await runInit([])
    expect(await readFile(join(root, 'package.json'), 'utf-8')).toBe(original)
  })

  it('nenhum texto manda rodar o harness com npx', async () => {
    const files = ['README.md', 'HOW_IT_WORKS.md'].map(f => join(REPO, f))
    for (const dir of ['src', 'scaffold']) {
      for (const e of await readdir(join(REPO, dir), { recursive: true, withFileTypes: true })) {
        if (e.isFile()) files.push(join(e.parentPath, e.name))
      }
    }
    for (const file of files) {
      expect(await readFile(file, 'utf-8'), file).not.toMatch(/npx (-y )?(@ai-harness|harness)/)
    }
  })
})
