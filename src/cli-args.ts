/**
 * Recusa argumentos não reconhecidos antes de qualquer gravação.
 * `withValue` lista as flags que consomem um valor (`--only x` ou `--only=x`).
 */
export function assertKnownFlags(args: string[], allowed: string[], withValue: string[] = []): void {
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i].split(/=(.*)/s)
    if (withValue.includes(flag)) {
      const value = inline ?? args[++i]
      if (!value || value.startsWith('--')) throw new Error(`${flag} exige um valor`)
      continue
    }
    if (allowed.includes(flag) && inline === undefined) continue
    const valid = [...allowed, ...withValue].join(', ')
    throw new Error(`Argumento desconhecido: "${args[i]}" (válidos: ${valid || 'nenhum'})`)
  }
}
