import { access } from 'fs/promises'
import { resolve } from 'path'

/** Pastas de `.harness/` que os comandos citam de forma relativa (`memory/mistakes.md`). */
const HARNESS_DIRS = ['skills', 'memory', 'core', 'hooks', 'specs', 'evolution', 'commands']

const PATH_RE = new RegExp(
  `(?<![\\w./\\\\-])(?:${HARNESS_DIRS.join('|')})/[^\\s\`'")\\]|]*`,
  'g',
)

const exists = (path: string) => access(path).then(() => true, () => false)

/**
 * Os comandos são escritos com caminhos relativos a `.harness/`
 * (`skills/_index.md`, `memory/mistakes.md`). Fora de lá, a IA lê o comando a
 * partir da raiz do projeto, onde `skills/` se confunde com `.claude/skills/`.
 * Devolve o texto com esses caminhos prefixados por `.harness/`.
 *
 * Só prefixa o que existe em `.harness/` e não existe na raiz: um caminho do
 * próprio projeto (`core/app.ts`) continua como está.
 */
export async function qualifyHarnessPaths(
  text: string,
  projectRoot: string,
  planned: (path: string) => boolean = () => false,
): Promise<string> {
  // parte literal: até o primeiro placeholder ({feature}, <nome>, *, $X)
  const literalOf = (token: string) =>
    token.split(/[{<*$]/)[0].replace(/[.,;:}>]+$/, '').replace(/\/+$/, '')

  const qualify = new Map<string, boolean>()
  for (const literal of new Set((text.match(PATH_RE) ?? []).map(literalOf))) {
    qualify.set(
      literal,
      (planned(resolve(projectRoot, '.harness', literal)) ||
        (await exists(resolve(projectRoot, '.harness', literal)))) &&
        !(await exists(resolve(projectRoot, literal))),
    )
  }

  return text.replace(PATH_RE, token => (qualify.get(literalOf(token)) ? `.harness/${token}` : token))
}
