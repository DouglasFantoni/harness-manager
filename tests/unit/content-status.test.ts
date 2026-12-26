import { readFile } from 'fs/promises'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { describe, expect, it } from 'vitest'
import { countEntries } from '../../src/content-status.js'

const SCAFFOLD = join(dirname(fileURLToPath(import.meta.url)), '../../scaffold')

describe('countEntries', () => {
  it('modelos do scaffold contam zero; uma entrada conta um', async () => {
    for (const f of ['core/glossary.md', 'memory/mistakes.md', 'memory/decisions.md', 'memory/patterns.md']) {
      const text = await readFile(join(SCAFFOLD, f), 'utf-8')
      expect(countEntries(text), f).toBe(0)
      expect(countEntries(`${text}\n### Novo\nx\n`), f).toBe(1)
    }
  })
})
