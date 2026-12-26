import { readFile } from 'fs/promises'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { describe, expect, it } from 'vitest'
import { countTokens } from '../../src/skill-minifier.js'

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), '../../scaffold/hooks')
const CEILINGS: Record<string, number> = {
  'pre-task': 300, 'post-task': 330, 'on-error': 300,
  'on-ambiguity': 220, 'on-skill-load': 170, 'on-command': 130,
}

describe('hooks do scaffold', () => {
  it('cabem no orçamento do Cursor e não são truncados', async () => {
    let total = 0
    for (const [name, ceiling] of Object.entries(CEILINGS)) {
      const text = await readFile(join(HOOKS, `${name}.md`), 'utf-8')
      const tokens = await countTokens(text)
      expect(tokens, name).toBeLessThanOrEqual(ceiling)
      expect(text.length, name).toBeLessThanOrEqual(2400)
      total += tokens
    }
    expect(total).toBeLessThanOrEqual(1600)
  })
})
