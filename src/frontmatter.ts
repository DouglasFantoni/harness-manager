import grayMatter from 'gray-matter'

/**
 * Único ponto que usa gray-matter. Por padrão ele executa (`eval`) um frontmatter
 * `---js`, e aqui o texto vem de arquivos do projeto e de registries remotas.
 */
const refuse = (): never => {
  throw new Error('frontmatter em JavaScript não é suportado')
}

export function matter(input: string): grayMatter.GrayMatterFile<string> {
  return grayMatter(input, { engines: { js: refuse, javascript: refuse } })
}

export namespace matter {
  // como objeto: com uma string, o gray-matter a reinterpretaria com as engines padrão (eval)
  export const stringify = (body: string, data: object): string =>
    grayMatter.stringify({ content: body }, data)
}
