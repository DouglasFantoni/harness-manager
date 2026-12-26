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
  for (const field of ['dependencies', 'devDependencies']) {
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

export async function warnThirdPartyHarnessDep(root: string): Promise<void> {
  const found = await findThirdPartyHarnessDep(root)
  if (!found.length) return
  console.warn(
    `⚠️  package.json: ${found.join(', ')} vem do npm e é um pacote de TERCEIRO, não este projeto.\n` +
    '   Remova a dependência antes do próximo install (instruções no README, seção Instalação).\n',
  )
}
