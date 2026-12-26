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
const SAFE_PREFIXES = ['file:', 'link:', 'workspace:', 'portal:', 'github:DouglasFantoni/']
// optionalDependencies também são instaladas sem ninguém pedir
const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']

export async function findThirdPartyHarnessDep(root: string): Promise<string[]> {
  let pkg: Record<string, Record<string, string> | undefined>
  try {
    pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf-8'))
  } catch {
    return []
  }
  const found: string[] = []
  for (const field of FIELDS) {
    for (const name of THIRD_PARTY_NAMES) {
      const version = pkg?.[field]?.[name]
      if (typeof version !== 'string') continue
      if (SAFE_PREFIXES.some(p => version.startsWith(p))) continue
      if (version.includes('github.com/DouglasFantoni/')) continue
      found.push(`${name}@${version} (${field})`)
    }
  }
  return found
}

export async function warnThirdPartyHarnessDep(root: string): Promise<void> {
  const found = await findThirdPartyHarnessDep(root)
  if (!found.length) return
  console.warn(
    `⚠️  package.json: ${found.join(', ')} vem do npm e é um pacote de TERCEIRO, não este projeto ` +
    `(que se chama "${PACKAGE_NAME}").\n` +
    '   Remova a dependência antes do próximo install (instruções no README, seção Instalação).\n',
  )
}
