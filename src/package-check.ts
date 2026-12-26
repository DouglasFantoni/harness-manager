import { readFile } from 'fs/promises'
import { resolve } from 'path'

/**
 * O projeto não está publicado no npm: os nomes abaixo, quando resolvidos pelo
 * registry, trazem código de terceiros. Versões antigas do `init` os adicionavam.
 */
const NAMES = ['@ai-harness/cli', '@ai-harness/sync']
const SAFE_PREFIXES = ['file:', 'link:', 'workspace:', 'portal:', 'github:DouglasFantoni/']

export async function findThirdPartyHarnessDep(root: string): Promise<string[]> {
  let pkg: Record<string, Record<string, string> | undefined>
  try {
    pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf-8'))
  } catch {
    return []
  }
  const found: string[] = []
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const name of NAMES) {
      const version = pkg?.[field]?.[name]
      if (typeof version !== 'string') continue
      if (SAFE_PREFIXES.some(p => version.startsWith(p))) continue
      if (version.includes('github.com/DouglasFantoni/')) continue
      found.push(`${name}@${version} (${field})`)
    }
  }
  return found
}

const REMOTE_RUN =
  /\b(npx|bunx|pnpx|npm exec|(?:pnpm|yarn) dlx)\s+((?:-\S+\s+)*)(?:@ai-harness\/(?:cli|sync)|harness|harness-manager)(?=$|[\s@;&|"'])/g

/**
 * O comando baixa um pacote de terceiro? Com `localInstall` (dependência segura
 * no package.json), só os que ignoram a instalação local (`dlx`) contam.
 */
export function runsThirdPartyHarness(command: string, localInstall = false): boolean {
  return [...command.matchAll(REMOTE_RUN)].some(([, runner, flags]) => {
    if (/(^|\s)--(no|no-install|offline)\s/.test(flags)) return false
    return !localInstall || runner.endsWith('dlx') || runner === 'pnpx'
  })
}

/** O package.json declara o harness a partir de uma origem segura (file:, workspace:...). */
export async function hasSafeHarnessDep(root: string): Promise<boolean> {
  const pkg = await readFile(resolve(root, 'package.json'), 'utf-8').then(JSON.parse).catch(() => null)
  const declared = ['dependencies', 'devDependencies', 'optionalDependencies']
    .some(field => NAMES.some(name => typeof pkg?.[field]?.[name] === 'string'))
  return declared && (await findThirdPartyHarnessDep(root)).length === 0
}

/** Pacotes de terceiro já presentes em node_modules. */
export async function findInstalledThirdParty(root: string): Promise<string[]> {
  if (await hasSafeHarnessDep(root)) return []
  const found: string[] = []
  for (const name of NAMES) {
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
    `⚠️  package.json: ${found.join(', ')} vem do npm e é um pacote de TERCEIRO, não este projeto.\n` +
    '   Remova a dependência antes do próximo install (instruções no README, seção Instalação).\n',
  )
}
