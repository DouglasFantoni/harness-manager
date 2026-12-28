import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runInit } from '../../src/commands/init.js'
import { findThirdPartyHarnessDep, hasLocalHarness, PACKAGE_NAME, runsThirdPartyHarness } from '../../src/package-check.js'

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

  it('kit-harness por versão do registry é acusado enquanto não há publicação', async () => {
    const found = async (version: string) => {
      await writeFile(join(root, 'package.json'), JSON.stringify({ devDependencies: { 'kit-harness': version } }))
      return [await findThirdPartyHarnessDep(root), await hasLocalHarness(root)]
    }
    for (const bad of ['^1.0.0', 'latest', '*', 'npm:outro@1', 'github:alguem/kit-harness']) {
      expect(await found(bad), bad).toEqual([[`kit-harness@${bad} (devDependencies)`], false])
    }
    for (const ok of [
      'file:../kit-harness-1.0.0.tgz', 'link:../harness', 'workspace:*', '../harness',
      'github:DouglasFantoni/harness-manager', 'DouglasFantoni/harness-manager#main',
      'git+https://github.com/DouglasFantoni/harness-manager.git',
      'git+ssh://git@github.com:DouglasFantoni/harness-manager.git', 'git@github.com:DouglasFantoni/harness-manager.git',
      'github:douglasfantoni/harness-manager', 'C:/dl/kit.tgz', 'C:\\dl\\kit.tgz', '..\\kit.tgz',
    ]) {
      expect(await found(ok), ok).toEqual([[], true])
    }
  })

  it('dependência do kit-harness não faz os nomes antigos vindos do código parecerem de terceiro', async () => {
    await writeFile(join(root, 'package.json'), JSON.stringify({
      devDependencies: { 'kit-harness': '^1.0.0', '@ai-harness/cli': 'file:../x.tgz' },
    }))
    expect(await hasLocalHarness(root)).toBe(true)
  })

  it('não confunde nome de step, comentário, workspace ou o próprio repositório com instalação', () => {
    const i = `npm ${'install'}`
    for (const command of [
      `- name: ${i} and test kit-harness\n  run: npm ci`,
      `npm ci # ${i} do kit-harness`,
      `${i} ./kit-harness-1.0.0.tgz # instala o kit-harness`,
      `${i} lodash -w kit-harness`,
      `${i} lodash --workspace kit-harness`,
      `${i} kit-harness@git+https://github.com/DouglasFantoni/harness-manager.git`,
      `${i} -g kit-harness@https://github.com/DouglasFantoni/harness-manager/archive/main.tar.gz`,
    ]) {
      expect(runsThirdPartyHarness(command, true), command).toBe(false)
    }
  })

  it('acusa instalação em workspace, subshell, redirecionamento e forma exec do Docker', () => {
    const add = 'add'
    for (const command of [
      `yarn workspace web ${add} kit-harness`, `pnpm --filter web ${add} kit-harness`,
      `npm --prefix app ${'install'} kit-harness`, `(npm i -g kit-harness)`, `npm i -g kit-harness>/dev/null`,
      `RUN ["npm","${'install'}","-g","kit-harness"]`, `run: npm i -g kit-harness # ferramenta`,
    ]) {
      expect(runsThirdPartyHarness(command, true), command).toBe(true)
    }
  })

  it('acusa instalar pelo nome no registry, não por arquivo ou pasta', () => {
    const install = (command: string) => runsThirdPartyHarness(command, true)
    for (const [manager, rest] of [
      ['npm install', '-g kit-harness'], ['npm i', '-D eslint kit-harness@latest'], ['npm -g add', 'kit-harness'],
      ['pnpm add', '"kit-harness@^1"'], ['yarn global add', 'kit-harness'], ['bun add', '-g @ai-harness/cli'],
    ]) {
      expect(install(`${manager} ${rest}`), `${manager} ${rest}`).toBe(true)
      expect(install(`cd app && ${manager} ${rest}; harness sync`)).toBe(true)
    }
    for (const rest of [
      '-g ./kit-harness-1.0.0.tgz', '-g kit-harness-1.0.0.tgz', '../kit-harness', 'kit-harness-outro',
      'kit-harness@file:../x.tgz', 'eslint && harness sync',
    ]) {
      expect(install(`npm ${'install'} ${rest}`), rest).toBe(false)
    }
    expect(install(`echo "npm ${'install'} -g kit-harness"`)).toBe(false)
  })

  it('o pacote se chama kit-harness e expõe os dois binários', async () => {
    const pkg = JSON.parse(await readFile(join(REPO, 'package.json'), 'utf-8'))
    const lock = JSON.parse(await readFile(join(REPO, 'package-lock.json'), 'utf-8'))
    expect(pkg.name).toBe(PACKAGE_NAME)
    expect(lock.name).toBe(PACKAGE_NAME)
    expect(lock.packages[''].name).toBe(PACKAGE_NAME)
    // `npx kit-harness` procura um binário com o nome do pacote
    expect(pkg.bin).toEqual({ harness: './dist/cli.js', 'kit-harness': './dist/cli.js' })
  })

  it('o pacote está pronto para o npm publish', async () => {
    const pkg = JSON.parse(await readFile(join(REPO, 'package.json'), 'utf-8'))
    expect(pkg.private).toBeUndefined()
    expect(pkg.license).toBe('MIT')
    expect(pkg.repository.url).toBe('git+https://github.com/DouglasFantoni/harness-manager.git')
    // dist/ não é versionado: sem isto, o publish levaria um build velho ou nenhum
    expect(pkg.scripts.prepack).toContain('npm run build')
    expect(pkg.files).toEqual(['dist/', 'scaffold/'])
  })

  it('reconhece a instalação local pelo nome atual ou pelo antigo a partir do código', async () => {
    const withDeps = async (deps: object) => {
      await writeFile(join(root, 'package.json'), JSON.stringify({ devDependencies: deps }))
      return hasLocalHarness(root)
    }
    expect(await withDeps({ 'kit-harness': 'file:../kit-harness-1.0.0.tgz' })).toBe(true)
    expect(await withDeps({ '@ai-harness/cli': 'file:../x.tgz' })).toBe(true)
    expect(await withDeps({ '@ai-harness/cli': 'latest' })).toBe(false)
    expect(await withDeps({})).toBe(false)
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

  // sem publicação, o nome no registry pode ser registrado por qualquer pessoa
  it('acusa baixar o kit-harness do registry enquanto não há publicação', () => {
    const cmd = (runner: string, rest = 'kit-harness sync') => `${runner} ${rest}`
    for (const runner of ['npx', 'npx -y', 'bunx', 'npm exec', 'pnpm dlx', 'yarn dlx']) {
      expect(runsThirdPartyHarness(cmd(runner)), runner).toBe(true)
    }
    expect(runsThirdPartyHarness(cmd('npx -p', 'kit-harness@latest harness sync'))).toBe(true)
    expect(runsThirdPartyHarness(cmd('npx --no'))).toBe(false)
    expect(runsThirdPartyHarness(cmd('npx'), true)).toBe(false)
    expect(runsThirdPartyHarness(cmd('pnpm dlx'), true)).toBe(true)
    expect(runsThirdPartyHarness('npx kit-harness-outro')).toBe(false)
  })

  it('nenhum texto manda rodar o harness com npx', async () => {
    const files = ['README.md', 'HOW_IT_WORKS.md', 'CHANGELOG.md'].map(f => join(REPO, f))
    for (const dir of ['src', 'scaffold']) {
      for (const e of await readdir(join(REPO, dir), { recursive: true, withFileTypes: true })) {
        if (e.isFile()) files.push(join(e.parentPath, e.name))
      }
    }
    for (const file of files) {
      const text = await readFile(file, 'utf-8')
      // `npx harness` e `npx @ai-harness/cli` baixam pacotes de outras pessoas
      expect(text, file).not.toMatch(/npx (-y )?(@ai-harness|harness\b)/)
      expect(text, file).not.toMatch(/(npm (i|install|add)|pnpm (add|dlx)|yarn add)( -\S+)* (@ai-harness\/|harness(@|\s|$))/m)
    }
  })

  // enquanto não houver publicação, o nome no registry pode ser registrado por qualquer um
  it('a documentação instala pelo .tgz e diz que o pacote não está no npm', async () => {
    const readme = await readFile(join(REPO, 'README.md'), 'utf-8')
    expect(readme).toMatch(/npm install -g \.\/kit-harness-[\d.]+\.tgz/)
    expect(readme).toMatch(/ainda não está publicado no npm/i)
    for (const file of ['README.md', 'HOW_IT_WORKS.md', 'CHANGELOG.md']) {
      const text = await readFile(join(REPO, file), 'utf-8')
      expect(text, file).not.toMatch(/npx (-y )?kit-harness/)
      expect(text, file).not.toMatch(/(npm (i|install|add)|pnpm (add|dlx)|yarn add)( -\S+)* kit-harness(@|\s|`|$)/m)
    }
  })
})
