import { access } from 'fs/promises'
import { relative, resolve } from 'path'
import { isInside, resolveReal } from '../safe-write.js'

/**
 * Um mirror cuja pasta leva (por link) para dentro de .harness/ ou para fora do
 * projeto não é gerado. Também avisa sobre resíduo já gravado dentro da fonte.
 */
export async function mirrorRootProblem(
  root: string,
  mirrorBase: string,
  opts: { quiet?: boolean } = {},
): Promise<string | null> {
  const realRoot = await resolveReal(root)
  const real = await resolveReal(mirrorBase)
  const rel = relative(root, mirrorBase)

  if (!isInside(resolve(root, '.harness'), mirrorBase) && isInside(resolve(realRoot, '.harness'), real)) {
    return `${rel} leva (por link) para dentro de .harness/ — mirror não gerado; remova o link`
  }
  if (!isInside(realRoot, real)) {
    return `${rel} leva (por link) para fora do projeto — mirror não gerado`
  }

  const leftover = resolve(root, '.harness/skills/_harness')
  if (!opts.quiet && await access(leftover).then(() => true, () => false)) {
    console.warn('⚠️  .harness/skills/_harness existe (mirror gravado na fonte por versão antiga) — apague se não for seu')
  }
  return null
}
