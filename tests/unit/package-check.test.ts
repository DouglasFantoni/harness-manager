import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runInit } from '../../src/commands/init.js'
import { findThirdPartyHarnessDep, warnThirdPartyHarnessDep, hasLocalHarness, PACKAGE_NAME, runsThirdPartyHarness } from '../../src/package-check.js'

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

  it('kit-harness do registry ou do código é este projeto; alias e fork não', async () => {
    const found = async (version: string) => {
      await writeFile(join(root, 'package.json'), JSON.stringify({ devDependencies: { 'kit-harness': version } }))
      return [await findThirdPartyHarnessDep(root), await hasLocalHarness(root)]
    }
    for (const ok of [
      'catalog:', '^1.0.0', '~1.0', '>=1 <2', 'latest', '*', 'npm:kit-harness@^1',
      'file:../kit-harness-1.0.0.tgz', 'link:../harness', 'workspace:*', '../harness',
      'github:DouglasFantoni/harness-manager', 'DouglasFantoni/harness-manager#main',
      'git+https://github.com/DouglasFantoni/harness-manager.git',
      'git+ssh://git@github.com:DouglasFantoni/harness-manager.git', 'git@github.com:DouglasFantoni/harness-manager.git',
      'github:douglasfantoni/harness-manager', 'C:/dl/kit.tgz', 'C:\\dl\\kit.tgz', '..\\kit.tgz',
    ]) {
      expect(await found(ok), ok).toEqual([[], true])
    }
    for (const other of ['npm:outro@1', 'github:alguem/kit-harness', 'alguem/kit-harness', 'npm:kit-harness-x@1']) {
      expect(await found(other), other).toEqual([[], false])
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
      `yarn workspace web ${add} @ai-harness/cli`, `pnpm --filter web ${add} @ai-harness/cli`,
      `npm --prefix app ${'install'} @ai-harness/cli`, `(npm i -g @ai-harness/cli)`, `npm i -g @ai-harness/cli>/dev/null`,
      `RUN ["npm","${'install'}","-g","@ai-harness/cli"]`, `run: npm i -g @ai-harness/cli # ferramenta`,
    ]) {
      expect(runsThirdPartyHarness(command, true), command).toBe(true)
    }
  })

  it('acusa instalar pelo nome no registry, não por arquivo ou pasta', () => {
    const install = (command: string) => runsThirdPartyHarness(command, true)
    for (const [manager, rest] of [
      ['npm install', '-g @ai-harness/cli'], ['npm i', '-D eslint @ai-harness/cli@latest'], ['npm -g add', '@ai-harness/cli'],
      ['pnpm add', '"@ai-harness/cli@^1"'], ['yarn global add', '@ai-harness/cli'], ['bun add', '-g @ai-harness/cli'],
    ]) {
      expect(install(`${manager} ${rest}`), `${manager} ${rest}`).toBe(true)
      expect(install(`cd app && ${manager} ${rest}; harness sync`)).toBe(true)
    }
    for (const rest of [
      '-g ./kit-harness-1.0.0.tgz', '-g kit-harness', '-D kit-harness@latest', '@ai-harness/cli-outro',
      '@ai-harness/cli@file:../x.tgz', 'eslint && harness sync',
    ]) {
      expect(install(`npm ${'install'} ${rest}`), rest).toBe(false)
    }
    expect(install(`echo "npm ${'install'} -g @ai-harness/cli"`)).toBe(false)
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

  it('acusa nome de terceiro passado por -p ou --package', () => {
    for (const rest of [
      '--package=harness kit-harness sync', '--package=@ai-harness/cli kit-harness', '-p harness-manager x',
      '-y -p ./a.tgz --package @ai-harness/sync@latest x',
    ]) {
      expect(runsThirdPartyHarness(`npx ${rest}`), rest).toBe(true)
    }
    // a instalação local não cobre um pacote pedido por nome
    for (const rest of ['-p harness x', '--package=@ai-harness/cli x', '--package=kit-harness --package=harness x']) {
      expect(runsThirdPartyHarness(`npx ${rest}`, true), rest).toBe(true)
    }
    for (const rest of ['tsc -p harness', '--package=harness-outro x', '--no -p harness x']) {
      expect(runsThirdPartyHarness(`npx ${rest}`), rest).toBe(false)
    }
  })

  it('o aviso no console cita o comando de instalação', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setPkg('latest')
    await warnThirdPartyHarnessDep(root)
    expect(warn.mock.calls.join('')).toContain('`npm install -D kit-harness`')
    expect(warn.mock.calls.join('')).not.toContain('${')
    warn.mockRestore()
  })

  it('não acusa o kit-harness publicado', () => {
    for (const runner of ['npx', 'npx -y', 'bunx', 'npm exec', 'pnpm dlx', 'yarn dlx']) {
      expect(runsThirdPartyHarness(`${runner} kit-harness sync`), runner).toBe(false)
    }
    expect(runsThirdPartyHarness(['npx', '--package=kit-harness@1 harness sync'].join(' '))).toBe(false)
    expect(runsThirdPartyHarness(['npx', '-p kit-harness harness sync'].join(' '))).toBe(false)
    expect(runsThirdPartyHarness(['npx', '--package=kit-harness-x harness sync'].join(' '))).toBe(true)
    for (const command of ['npm install -g kit-harness', 'pnpm add -D kit-harness@^1']) {
      expect(runsThirdPartyHarness(command), command).toBe(false)
    }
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
      expect(text, file).not.toMatch(/(npm (i|install|add)|pnpm (add|dlx)|yarn add)( -\S+)* (@ai-harness\/|harness(?![\w-]))/m)
    }
  })

  it('a documentação instala pelo npm e não diz mais que o pacote não foi publicado', async () => {
    const readme = await readFile(join(REPO, 'README.md'), 'utf-8')
    expect(readme).toMatch(/^npm install -g kit-harness\b/m)
    for (const file of ['README.md', 'CHANGELOG.md', 'src/package-check.ts', 'src/doctor/checks.ts']) {
      const text = await readFile(join(REPO, file), 'utf-8')
      expect(text, file).not.toMatch(/ainda não (está |foi )?(publicado|no npm)/i)
    }
  })

  it('o scaffold não leva specs internas para o projeto do usuário', async () => {
    expect((await readdir(join(REPO, 'scaffold/specs'))).sort()).toEqual(['_index.md', '_template.md'])
  })
})
