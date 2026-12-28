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
const SAFE_PREFIXES = ['file:', 'link:', 'workspace:', 'portal:', 'github:DouglasFantoni/', 'DouglasFantoni/', './', '../', '/']
// PACKAGE_NAME entra nas listas só enquanto não for publicado: até lá, quem
// registrar o nome no npm entrega o próprio código. Tirar ao publicar.
const UNTRUSTED_NAMES = [...THIRD_PARTY_NAMES, PACKAGE_NAME]
// optionalDependencies também são instaladas sem ninguém pedir
const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']

export async function findThirdPartyHarnessDep(root: string, names = UNTRUSTED_NAMES): Promise<string[]> {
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
      if (SAFE_PREFIXES.some(p => version.startsWith(p))) continue
      if (version.includes('github.com/DouglasFantoni/')) continue
      found.push(`${name}@${version} (${field})`)
    }
  }
  return found
}

const REMOTE_RUN = new RegExp(
  String.raw`\b(npx|bunx|pnpx|npm exec|npm x|bun x|(?:pnpm|yarn) dlx)\s+((?:-\S+\s+)*)["']?` +
  String.raw`(?:@ai-harness\/(?:cli|sync)|harness|harness-manager|${PACKAGE_NAME})(?=$|[\s@;&|"'])`,
  'g',
)

const INSTALL = /\b(?:npm\s+(?:-\S+\s+)*(?:i|install|add)|pnpm\s+(?:-\S+\s+)*(?:i|install|add)|yarn\s+(?:global\s+)?add|bun\s+(?:i|install|add))\s+(.*)/

/** Pacote pelo nome no registry (com ou sem versão); caminho, .tgz e git do projeto ficam de fora. */
function isRegistrySpec(argument: string): boolean {
  const spec = argument.replace(/^["']|["',\]]+$/g, '')
  return UNTRUSTED_NAMES.some(name =>
    spec === name ||
    (spec.startsWith(`${name}@`) && !SAFE_PREFIXES.some(p => spec.slice(name.length + 1).startsWith(p))))
}

/**
 * O comando baixa do registry algo que não é este projeto? Com `localInstall` (o projeto
 * declara o harness), só os que ignoram a instalação local (`dlx`) contam.
 * Instalar pelo nome baixa sempre.
 */
export function runsThirdPartyHarness(command: string, localInstall = false): boolean {
  // citar o comando num `echo` não o executa
  const executed = command.split(/&&|\|\||[;|]/)
    .filter(part => !/^\s*(?:-\s+)?(?:run:\s*|RUN\s+)?(?:echo|printf)\b/.test(part))
    .join('\n')
  const installs = executed.split('\n').some(part => INSTALL.exec(part)?.[1].split(/\s+/).some(isRegistrySpec))
  if (installs) return true
  return [...executed.matchAll(REMOTE_RUN)].some(([, runner, flags]) => {
    if (/(^|\s)--(no|no-install|offline)\s/.test(flags)) return false
    return !localInstall || runner.endsWith('dlx') || runner === 'pnpx'
  })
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

/** O projeto declara este pacote a partir do código: o comando `harness` local é o nosso. */
export async function hasLocalHarness(root: string): Promise<boolean> {
  const ours = (await declaredNames(root)).includes(PACKAGE_NAME) &&
    (await findThirdPartyHarnessDep(root, [PACKAGE_NAME])).length === 0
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
    `("${PACKAGE_NAME}", ainda não publicado no npm).\n` +
    '   Remova a dependência antes do próximo install (instruções no README, seção Instalação).\n',
  )
}
