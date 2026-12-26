import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest'
import {
  assertSafeLocalName,
  compareSemver,
  localInstallName,
  parsePackageRef,
  resolveRulePackUrl,
  resolveSkillUrl,
  type RegistryConfig,
  fetchRegistryText,
  mergeRegistryDefaults,
  resolveAuthToken,
} from '../../src/registry-remote.js'

const defaults: RegistryConfig = {
  skills_base_url: 'https://example.com/official/skills',
  rules_base_url: 'https://example.com/official/rules',
  scopes: {
    myorg: {
      skills_base_url: 'https://example.com/myorg/skills',
      rules_base_url: 'https://example.com/myorg/rules',
    },
  },
}

describe('parsePackageRef', () => {
  it('parses plain skill name', () => {
    expect(parsePackageRef('nestjs')).toEqual({ scope: null, name: 'nestjs', raw: 'nestjs' })
  })

  it('parses scoped ref @org/name', () => {
    expect(parsePackageRef('@myorg/payroll')).toEqual({
      scope: 'myorg',
      name: 'payroll',
      raw: '@myorg/payroll',
    })
  })

  it('rejects invalid scoped ref', () => {
    expect(() => parsePackageRef('@invalid')).toThrow()
  })
})

describe('resolveSkillUrl', () => {
  it('resolves official skill from skills_base_url', () => {
    expect(resolveSkillUrl('nestjs', defaults)).toBe(
      'https://example.com/official/skills/nestjs/SKILL.md',
    )
  })

  it('resolves scoped skill from scopes config', () => {
    expect(resolveSkillUrl('@myorg/payroll', defaults)).toBe(
      'https://example.com/myorg/skills/payroll/SKILL.md',
    )
  })

  it('throws when scoped scope is not configured', () => {
    expect(() => resolveSkillUrl('@unknown/foo', defaults)).toThrow('scope')
  })

  it('accepts absolute URL as-is', () => {
    const url = 'https://cdn.example.com/custom/SKILL.md'
    expect(resolveSkillUrl(url, defaults)).toBe(url)
  })
})

describe('resolveRulePackUrl', () => {
  it('resolves official rule pack', () => {
    expect(resolveRulePackUrl('typescript', defaults)).toBe(
      'https://example.com/official/rules/typescript.md',
    )
  })

  it('resolves scoped rule pack', () => {
    expect(resolveRulePackUrl('@myorg/security', defaults)).toBe(
      'https://example.com/myorg/rules/security.md',
    )
  })
})

describe('compareSemver', () => {
  it('detects same version', () => {
    expect(compareSemver('1.2.3', '1.2.3')).toEqual({ kind: 'same', breaking: false })
  })

  it('detects patch update', () => {
    expect(compareSemver('1.2.3', '1.2.4')).toEqual({ kind: 'patch', breaking: false })
  })

  it('detects minor update', () => {
    expect(compareSemver('1.2.3', '1.3.0')).toEqual({ kind: 'minor', breaking: false })
  })

  it('detects major breaking update', () => {
    expect(compareSemver('1.2.3', '2.0.0')).toEqual({ kind: 'major', breaking: true })
  })

  it('treats missing local version as safe update', () => {
    expect(compareSemver(null, '2.0.0')).toEqual({ kind: 'unknown', breaking: false })
  })
})

describe('token preso ao destino', () => {
  const config = mergeRegistryDefaults({
    skills_base_url: 'https://reg.example.com/base',
    rules_base_url: 'https://reg.example.com/rules',
    scopes: {
      acme: { skills_base_url: 'https://acme.example.com/s', token_env: 'HARNESS_ACME_T' },
    },
  })
  const token = (url: string, scope?: string) => resolveAuthToken(url, { config, scope })

  beforeEach(() => {
    vi.stubEnv('GITHUB_TOKEN', 'gh')
    vi.stubEnv('HARNESS_REGISTRY_TOKEN', 'reg')
    vi.stubEnv('HARNESS_ACME_T', 'acme')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('envia cada token só para o seu destino, por HTTPS', () => {
    expect(token('https://raw.githubusercontent.com/o/r/main/x.md')).toBe('gh')
    expect(token('https://reg.example.com/base/x/SKILL.md')).toBe('reg')
    expect(token('https://acme.example.com/s/x/SKILL.md', 'acme')).toBe('acme')
    for (const url of [
      'https://terceiro.example.org/x.md',
      'http://raw.githubusercontent.com/o/r/x.md',
      'https://raw.githubusercontent.com.evil.test/x.md',
      'https://user@raw.githubusercontent.com/x.md',
      'https://reg.example.com/base-evil/x.md',
      'http://127.0.0.1:1234/x/SKILL.md',
    ]) {
      expect(token(url), url).toBeUndefined()
    }
    expect(token('https://acme.example.com/outro/x.md', 'acme')).toBeUndefined()
    expect(token('https://acme.example.com/s/x.md')).toBe('reg') // base configurada, sem escopo
    expect(token('https://terceiro.example.org/x.md', 'acme')).toBeUndefined()
  })

  it('não leva o token no redirecionamento para outro host e recusa https → http', async () => {
    const calls: Array<[string, string | undefined]> = []
    let location = 'https://cdn.example.org/x'
    vi.stubGlobal('fetch', async (url: string, init: any) => {
      calls.push([url, init.headers.Authorization])
      return calls.length === 1
        ? new Response(null, { status: 302, headers: { location } })
        : new Response('ok')
    })
    await expect(fetchRegistryText('https://raw.githubusercontent.com/x', { config })).resolves.toBe('ok')
    expect(calls).toEqual([
      ['https://raw.githubusercontent.com/x', 'Bearer gh'],
      ['https://cdn.example.org/x', undefined],
    ])
    calls.length = 0
    location = 'http://cdn.example.org/x'
    await expect(fetchRegistryText('https://raw.githubusercontent.com/x', { config })).rejects.toThrow('recusado')
  })

  it('desiste de um servidor que não responde', async () => {
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      new Promise((_ok, fail) => {
        init.signal!.addEventListener('abort', () => fail(init.signal!.reason))
      }))
    await expect(
      fetchRegistryText('https://terceiro.example.org/x.md', { config, timeoutMs: 20 }),
    ).rejects.toThrow(/Sem resposta/)
  })
})

describe('nome local de skill e rule pack', () => {
  it('aceita nomes simples, com escopo e vindos de URL', () => {
    expect(localInstallName(parsePackageRef('nestjs'))).toBe('nestjs')
    expect(localInstallName(parsePackageRef('@myorg/payroll'))).toBe('myorg-payroll')
    expect(localInstallName(parsePackageRef('https://example.com/x/my_skill.v2/SKILL.md'))).toBe('my_skill.v2')
  })

  it.each([
    '../../fora',
    '@myorg/../../../fora',
    '@../x',
    'a/b',
    'a\\b',
    'C:evil',
    '..',
    '.oculto',
    'ponto-no-fim.',
  ])('recusa "%s" antes de montar um caminho', input => {
    expect(() => localInstallName(parsePackageRef(input))).toThrow(/Nome inválido/)
  })

  it('valida o alvo de skill-sync e rule-sync', () => {
    expect(() => assertSafeLocalName('../core/rules')).toThrow(/Nome inválido/)
    expect(assertSafeLocalName('harness-orchestrator')).toBe('harness-orchestrator')
    expect(assertSafeLocalName('_self-update')).toBe('_self-update')
  })
})
