import { describe, expect, it } from 'vitest'
import { stripPackBookkeeping } from '../../src/harness-utils.js'

const custom = (body: string) =>
  `## Customizações do projeto\n\n<!-- HARNESS:CUSTOM:START -->\n${body}<!-- HARNESS:CUSTOM:END -->\n`

describe('stripPackBookkeeping', () => {
  it('tira Meta e customização vazia; mantém outras cercas yaml', () => {
    const pack = '# Rules\n\n## Meta\n\n```yaml\nversion: "1"\n```\n\n## R\n\n```yaml\na: 1\n```\n\n' + custom('')
    const out = stripPackBookkeeping(pack)
    expect(out).not.toContain('## Meta')
    expect(out).not.toContain('Customizações')
    expect(out).toContain('a: 1')
  })

  it('mantém customização preenchida', () => {
    expect(stripPackBookkeeping(custom('- minha regra\n'))).toContain('minha regra')
  })
})
