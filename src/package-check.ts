import { readFile } from 'fs/promises'
import { resolve } from 'path'

/** Nome deste pacote (binários: `harness` e `kit-harness`). */
export const PACKAGE_NAME = 'kit-harness'

/**
 * Nomes que versões antigas do `init` adicionavam ao package.json do projeto.
 * No registry do npm eles pertencem a terceiros: um install traria código de
 * outra pessoa. O nome deste projeto é `kit-harness` e nunca entra nesta lista.
 */
const THIRD_PARTY_NAMES = ['@ai-harness/cli', '@ai-harness/sync']
const SAFE_PREFIXES = ['file:', 'link:', 'workspace:', 'portal:']
/** Caminho local (Unix ou Windows). */
const LOCAL_PATH = /^(\.{1,2}[\\/]|~?[\\/]|[A-Za-z]:[\\/])/
/** Este repositório no GitHub, por atalho, URL ou ssh (o GitHub não diferencia maiúsculas). */
const OWN_REPO = /^((github:)?|(git\+)?(https?|ssh|git):\/\/([^/]*@)?github\.com[:/]|git@github\.com:)douglasfantoni\//i

/** A origem declarada é o código, não o registry? */
const isTrustedSource = (version: string) =>
  SAFE_PREFIXES.some(p => version.startsWith(p)) || LOCAL_PATH.test(version) || OWN_REPO.test(version)
/** Versão, range ou tag do registry, ou alias para o próprio pacote. */
const REGISTRY_VERSION = new RegExp(String.raw`^(npm:${PACKAGE_NAME}(@|$))?[^:/\\]*$`)
// optionalDependencies também são instaladas sem ninguém pedir
const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']

export async function findThirdPartyHarnessDep(root: string, names = THIRD_PARTY_NAMES): Promise<string[]> {
  let pkg: Record<string, Record<string, string> | undefined>
  try {
    pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf-8'))
  } catch {
    return []
  }
  const found: string[] = []
  for (const field of FIELDS) {
    for (const name of names) {
      const version = pkg?.[field]?.[name]
      if (typeof version !== 'string') continue
      if (isTrustedSource(version)) continue
      found.push(`${name}@${version} (${field})`)
    }
  }
  return found
}

const RUNNERS = String.raw`\b(npx|bunx|pnpx|npm exec|npm x|bun x|(?:pnpm|yarn) dlx)\s+`
const THIRD_PARTY_SPEC = String.raw`["']?(?:@ai-harness\/(?:cli|sync)|harness|harness-manager)(?=$|[\s@;&|"'])`
/** O comando pedido é um nome de terceiro. */
const REMOTE_RUN = new RegExp(String.raw`${RUNNERS}((?:-\S+\s+)*)${THIRD_PARTY_SPEC}`, 'g')
/** `-p`/`--package` pede um pacote de terceiro, qualquer que seja o comando. */
const REMOTE_PACKAGE = new RegExp(
  String.raw`${RUNNERS}((?:(?:-p|--package)\s+\S+\s+|-\S+\s+)*?)(?:-p|--package)(?:=|\s+)${THIRD_PARTY_SPEC}`,
  'g',
)

const MANAGERS = ['npm', 'pnpm', 'yarn', 'bun']
/** Flags cujo valor é uma pasta ou um workspace, não um pacote. */
const FLAGS_WITH_VALUE = ['-w', '--workspace', '--prefix', '--filter', '-F', '-C', '--dir', '--cwd']

/** Pacote pelo nome no registry (com ou sem versão); caminho, .tgz e git do projeto ficam de fora. */
function isRegistrySpec(spec: string): boolean {
  return THIRD_PARTY_NAMES.some(name =>
    spec === name || (spec.startsWith(`${name}@`) && !isTrustedSource(spec.slice(name.length + 1))))
}

/** Algum `install`/`add` de um gerenciador de pacotes pede um dos nomes ao registry? */
function installsFromRegistry(command: string): boolean {
  const lines = command.split('\n')
    // o nome de um step e os comentários não são executados
    .filter(line => !/^\s*(?:-\s+)?name:/.test(line))
    .map(line => line.replace(/(^|\s)#.*/, '$1'))
  return lines.flatMap(line => line.split(/[;&|()>]/)).some(part => {
    if (/^\s*(?:-\s+)?(?:run:\s*|RUN\s+)?(?:echo|printf)\b/.test(part)) return false
    // aspas, vírgulas e colchetes somem: vale também para a forma RUN ["npm", "install", …]
    const tokens = part.split(/[\s"',[\]]+/).filter(Boolean)
    const start = tokens.findIndex(t => MANAGERS.includes(t))
    if (start < 0) return false
    const words = tokens.slice(start + 1).filter((t, i, all) =>
      !t.startsWith('-') && !FLAGS_WITH_VALUE.includes(all[i - 1]))
    if (words[0] === 'global') words.shift()
    else if (words[0] === 'workspace') words.splice(0, 2)
    return ['i', 'install', 'add'].includes(words[0]) && words.slice(1).some(isRegistrySpec)
  })
}

/**
 * O comando baixa do registry algo que não é este projeto? Com `localInstall` (o projeto
 * declara o harness), o comando pelo nome usa a cópia local e só os que a ignoram (`dlx`) contam.
 * `-p`/`--package` de terceiro e instalar pelo nome baixam sempre.
 */
export function runsThirdPartyHarness(command: string, localInstall = false): boolean {
  // citar o comando num `echo` não o executa
  const executed = command.split(/&&|\|\||[;|]/)
    .filter(part => !/^\s*(?:-\s+)?(?:run:\s*|RUN\s+)?(?:echo|printf)\b/.test(part))
    .join('\n')
  if (installsFromRegistry(command)) return true
  return [REMOTE_RUN, REMOTE_PACKAGE].some(pattern => [...executed.matchAll(pattern)].some(([, runner, flags]) => {
    if (/(^|\s)--(no|no-install|offline)\s/.test(flags)) return false
    if (pattern === REMOTE_PACKAGE) return true
    // `--package=kit-harness harness`: o binário vem deste pacote
    if (new RegExp(String.raw`(^|\s)--package=["']?${PACKAGE_NAME}(?=$|[\s@"'])`).test(flags)) return false
    return !localInstall || runner.endsWith('dlx') || runner === 'pnpx'
  }))
}

async function declaredNames(root: string): Promise<string[]> {
  const pkg = await readFile(resolve(root, 'package.json'), 'utf-8').then(JSON.parse).catch(() => null)
  return FIELDS.flatMap(field => Object.keys(pkg?.[field] ?? {}))
}

/** Os nomes antigos estão declarados a partir do código (file:, workspace:...). */
async function hasOldNameFromSource(root: string): Promise<boolean> {
  const declared = await declaredNames(root)
  return THIRD_PARTY_NAMES.some(n => declared.includes(n)) &&
    (await findThirdPartyHarnessDep(root, THIRD_PARTY_NAMES)).length === 0
}

/** O projeto declara este pacote (do registry ou do código): o `harness` local é o nosso. */
export async function hasLocalHarness(root: string): Promise<boolean> {
  const pkg = await readFile(resolve(root, 'package.json'), 'utf-8').then(JSON.parse).catch(() => null)
  const versions: unknown[] = FIELDS.map(field => pkg?.[field]?.[PACKAGE_NAME]).filter(v => v !== undefined)
  // um alias (`npm:outro`) ou um fork no git com o mesmo nome não é este projeto
  const ours = versions.length > 0 && versions.every(v =>
    typeof v === 'string' && (isTrustedSource(v) || v.startsWith('catalog:') || REGISTRY_VERSION.test(v)))
  return ours || hasOldNameFromSource(root)
}

/** Pacotes de terceiro já presentes em node_modules. */
export async function findInstalledThirdParty(root: string): Promise<string[]> {
  if (await hasOldNameFromSource(root)) return []
  const found: string[] = []
  for (const name of THIRD_PARTY_NAMES) {
    const path = `node_modules/${name}`
    const pkg = await readFile(resolve(root, path, 'package.json'), 'utf-8')
      .then(JSON.parse).catch(() => null)
    // `private: true` não vem do registry: é uma instalação a partir do código
    if (pkg && pkg.private !== true) found.push(path)
  }
  return found
}

export async function warnThirdPartyHarnessDep(root: string): Promise<void> {
  const found = await findThirdPartyHarnessDep(root)
  if (!found.length) return
  console.warn(
    `⚠️  package.json: ${found.join(', ')} vem do npm e é um pacote de TERCEIRO, não este projeto ` +
    `("${PACKAGE_NAME}").\n` +
    `   Remova a dependência antes do próximo install e use \`npm install -D ${PACKAGE_NAME}\`.\n`,
  )
}
