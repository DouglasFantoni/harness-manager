import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
    buildHarnessHooksFromRegistry,
    buildHarnessPromptHook,
    HARNESS_HOOK_CURSOR_MAP,
    mergeCursorHooksFile,
    readHarnessHookBody,
} from '../../src/adapters/cursor-hooks.js'
import type { HookMeta } from '../../src/types.js'

const hooks: HookMeta[] = [
  {
    name: 'pre-task',
    file: 'pre-task.md',
    triggers: 'start',
    blocks: true,
    weight: 300,
    always_load: true,
  },
  {
    name: 'on-error',
    file: 'on-error.md',
    triggers: 'error',
    blocks: true,
    weight: 250,
    always_load: true,
  },
]

describe('cursor-hooks', () => {
  it('maps known harness hooks to Cursor events', () => {
    expect(HARNESS_HOOK_CURSOR_MAP['pre-task']).toEqual([{ event: 'beforeSubmitPrompt' }])
    expect(HARNESS_HOOK_CURSOR_MAP['on-error']).toEqual([{ event: 'postToolUseFailure' }])
  })

  it('buildHarnessPromptHook tags _harness and includes body', () => {
    const def = buildHarnessPromptHook('pre-task', '- [ ] Scope clear?')
    expect(def._harness).toBe('pre-task')
    expect(def.type).toBe('prompt')
    expect(def.prompt).toContain('pre-task')
    expect(def.prompt).toContain('Scope clear?')
    expect(def.prompt).toContain('$ARGUMENTS')
  })

  it('buildHarnessHooksFromRegistry creates prompt hooks per event', () => {
    const bodies = new Map([
      ['pre-task', 'Checklist A'],
      ['on-error', 'Checklist B'],
    ])
    const file = buildHarnessHooksFromRegistry(hooks, bodies)
    expect(file.version).toBe(1)
    expect(file.hooks.beforeSubmitPrompt?.length).toBe(1)
    expect(file.hooks.postToolUseFailure?.length).toBe(1)
    expect(file.hooks.beforeSubmitPrompt?.[0]._harness).toBe('pre-task')
  })

  it('não usa failClosed por padrão, só com fail_closed no hook', () => {
    const bodies = new Map([['pre-task', 'A'], ['on-error', 'B']])
    const def = buildHarnessHooksFromRegistry(hooks, bodies)
    expect(Object.values(def.hooks).flat().every(h => !('failClosed' in h))).toBe(true)

    const strict = buildHarnessHooksFromRegistry([{ ...hooks[0], fail_closed: true }], bodies)
    expect(strict.hooks.beforeSubmitPrompt?.[0].failClosed).toBe(true)
  })

  // o Cursor compara o matcher com `UserPromptSubmit`, nunca com o texto do prompt
  it('on-command não usa matcher e limita o próprio escopo a slash commands', () => {
    const onCommand: HookMeta = { ...hooks[0], name: 'on-command', file: 'on-command.md' }
    const file = buildHarnessHooksFromRegistry([onCommand], new Map([['on-command', 'C']]))
    const def = file.hooks.beforeSubmitPrompt?.[0]
    expect(def?.matcher).toBeUndefined()
    expect(def?.prompt).toContain('starts with a slash command')
    expect(def?.prompt).toContain('{"ok": true}')
  })

  it('readHarnessHookBody devolve o mesmo texto com CRLF ou LF', async () => {
    const root = await mkdtemp(join(tmpdir(), 'harness-hooks-'))
    try {
      await mkdir(join(root, 'hooks'))
      await writeFile(join(root, 'hooks/pre-task.md'), '---\r\nx: 1\r\n---\r\n# Hook\r\n\r\n- item\r\n')
      expect(await readHarnessHookBody(root, hooks[0])).toBe('# Hook\n\n- item')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('mergeCursorHooksFile preserves non-harness hooks', () => {
    const existing = {
      version: 1,
      hooks: {
        afterFileEdit: [{ command: '.cursor/hooks/format.sh' } as never],
        beforeSubmitPrompt: [
          {
            type: 'prompt' as const,
            prompt: 'custom',
            timeout: 5,
            _harness: 'pre-task',
          },
        ],
      },
    }
    const harness = buildHarnessHooksFromRegistry(
      hooks,
      new Map([
        ['pre-task', 'New checklist'],
        ['on-error', 'Error policy'],
      ]),
    )
    const merged = mergeCursorHooksFile(existing, harness)
    expect(merged.hooks.afterFileEdit).toHaveLength(1)
    expect(merged.hooks.beforeSubmitPrompt?.some(h => h._harness === 'pre-task')).toBe(true)
    expect(merged.hooks.beforeSubmitPrompt?.find(h => h._harness === 'pre-task')?.prompt).toContain(
      'New checklist',
    )
  })
})
