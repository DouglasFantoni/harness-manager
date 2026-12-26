import { access, readFile } from 'fs/promises'
import { resolve } from 'path'
import {
    compareSemver,
    fetchRegistryText,
    formatSemverWarning,
    loadRegistryConfig,
    assertSafeLocalName,
    localInstallName,
    parsePackageRef,
    resolveSkillChangelogUrl,
    resolveSkillUrl,
} from '../registry-remote.js'
import {
    backupNotice,
    CUSTOM_END,
    CUSTOM_START,
    extractMeta,
    extractVersion,
    injectLocalMeta,
    sameIgnoringSyncDate,
    writeRemoteItem,
} from '../remote-meta.js'
import { OutputWriter, withWriter } from '../safe-write.js'
import { assertKnownFlags } from '../cli-args.js'
import { keepLocalFrontmatter, renameInFrontmatter } from '../skill-frontmatter.js'

function harnessDir() { return resolve(process.cwd(), '.harness') }
function skillsDir() { return resolve(harnessDir(), 'skills') }

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface SkillMeta {
  source?: string
  version?: string
  synced_at?: string
  sync?: boolean
  registry_ref?: string
}

interface SyncResult {
  skill: string
  status: 'updated' | 'skipped' | 'disabled' | 'no-source' | 'error' | 'up-to-date'
  fromVersion?: string
  toVersion?: string
  error?: string
  backup?: string
  breaking?: boolean
}

// ─── Comandos públicos ────────────────────────────────────────────────────────

export async function runSkillSync(args: string[]): Promise<void> {
  assertKnownFlags(args.filter(a => a.startsWith('--')), ['--dry-run', '--check'])
  const dryRun  = args.includes('--dry-run')
  const check   = args.includes('--check')
  const target  = args.find(a => !a.startsWith('--'))
  if (target) assertSafeLocalName(target)

  if (check) {
    await checkUpdates(target)
    return
  }

  const results = await withWriter(process.cwd(), dryRun, undefined, async out =>
    target ? [await syncSkill(target, out, dryRun)] : syncAllSkills(out, dryRun))

  printSyncResults(results, dryRun)
}

export async function runSkillAdd(args: string[]): Promise<void> {
  const input = args[0]

  if (!input) {
    console.error('❌ Informe a skill: harness skill-add <nome> | @escopo/nome> | <url>')
    const cfg = await loadRegistryConfig()
    console.log(`\n   Registry oficial: ${cfg.skills_base_url}`)
    console.log('   Escopos privados: registry.scopes em harness.config.json')
    process.exit(1)
  }

  const registryConfig = await loadRegistryConfig()
  let ref: ReturnType<typeof parsePackageRef>
  let url: string
  let installName: string

  try {
    ref = parsePackageRef(input)
    url = resolveSkillUrl(input, registryConfig)
    installName = localInstallName(ref)
  } catch (err: unknown) {
    console.error(`❌ ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }

  const destDir = resolve(skillsDir(), installName)
  const destPath = resolve(destDir, 'SKILL.md')

  if (await fileExists(destPath)) {
    console.log(`⚠️  Skill já existe em .harness/skills/${installName}/`)
    console.log('   Para atualizar: harness skill-sync ' + installName)
    return
  }

  console.log(`📥 Buscando skill "${input}" da registry...\n`)

  let remote: string
  try {
    remote = await fetchRegistryText(url, { config: registryConfig, scope: ref.scope })
  } catch {
    console.error(`❌ Skill "${input}" não encontrada na registry.`)
    console.log(`   URL tentada: ${url}`)
    process.exit(1)
  }

  const version = extractVersion(remote) ?? undefined
  const withMeta = injectLocalMeta(renameInFrontmatter(remote, installName), {
    source: url,
    version,
    synced_at: today(),
    sync: true,
    registry_ref: ref.raw,
  })

  const written = await withWriter(process.cwd(), false, undefined, out =>
    writeRemoteItem(out, destPath, withMeta))
  if (written.status === 'conflict') {
    console.error(`❌ Não instalado: ${written.reason}`)
    process.exit(1)
  }

  console.log(`✅ Skill instalada em .harness/skills/${installName}/SKILL.md`)
  console.log(`   Referência: ${ref.raw}`)
  console.log(`   Versão: ${version ?? 'desconhecida'}`)
  console.log(`   Source: ${url}`)
  console.log('\n   Para customizar, edite a seção:')
  console.log('   ## Customizações do projeto')
  console.log('   <!-- HARNESS:CUSTOM:START -->')
  console.log('   Suas regras aqui')
  console.log('   <!-- HARNESS:CUSTOM:END -->')
  console.log('\n   Rode "harness sync" para gerar os adapters.')
}

// ─── Lógica de sync ──────────────────────────────────────────────────────────

async function syncAllSkills(out: OutputWriter, dryRun: boolean): Promise<SyncResult[]> {
  const dirs = await listSkillDirs()
  return Promise.all(dirs.map(name => syncSkill(name, out, dryRun)))
}

async function syncSkill(name: string, out: OutputWriter, dryRun: boolean): Promise<SyncResult> {
  const skillPath = resolve(skillsDir(), name, 'SKILL.md')

  const local = await readFile(skillPath, 'utf-8').catch(() => null)
  if (!local) {
    return { skill: name, status: 'error', error: 'SKILL.md não encontrado' }
  }

  const meta = extractMeta(local)

  // Sync desativado para esta skill
  if (meta.sync === false) {
    return { skill: name, status: 'disabled' }
  }

  // Sem source declarado — skill local, não sincronizável
  if (!meta.source) {
    return { skill: name, status: 'no-source' }
  }

  const registryConfig = await loadRegistryConfig()
  let remote: string
  try {
    remote = await fetchRegistryText(meta.source, {
      config: registryConfig,
      scope: scopeOf(meta),
    })
  } catch (err: unknown) {
    return { skill: name, status: 'error', error: err instanceof Error ? err.message : String(err) }
  }

  const remoteVersion: string | undefined = extractVersion(remote) ?? undefined
  const semver = compareSemver(meta.version, remoteVersion)

  // Mesma versão — sem mudanças
  if (meta.version && remoteVersion === meta.version) {
    return { skill: name, status: 'up-to-date', fromVersion: meta.version }
  }

  if (!remoteVersion) {
    const current = injectCustomBlock(local, extractCustomBlock(local))
    if (sameIgnoringSyncDate(mergeSkill(local, remote, meta, name), current)) {
      return { skill: name, status: 'up-to-date', fromVersion: meta.version ?? 'sem versão' }
    }
  }

  if (!dryRun) {
    const warning = formatSemverWarning(name, meta.version, remoteVersion, semver)
    if (warning) {
      console.log(warning)
      await logChangelogIfPresent(meta.source, registryConfig, meta)
    }
  }

  const written = await writeRemoteItem(out, skillPath, mergeSkill(local, remote, meta, name))
  if (written.status === 'conflict') {
    return { skill: name, status: 'error', error: written.reason }
  }

  return {
    skill: name,
    status: 'updated',
    backup: written.backup,
    fromVersion: meta.version,
    toVersion: remoteVersion ?? undefined,
    breaking: semver.breaking,
  }
}

async function checkUpdates(target?: string): Promise<void> {
  const dirs = target ? [target] : await listSkillDirs()
  console.log('🔍 Verificando atualizações...\n')

  let hasUpdates = false
  let failures = 0

  for (const name of dirs) {
    const skillPath = resolve(skillsDir(), name, 'SKILL.md')
    const local = await readFile(skillPath, 'utf-8').catch(() => null)
    if (!local) {
      if (target) {
        console.log(`   ❌ ${name}: SKILL.md não encontrado`)
        failures++
      }
      continue
    }

    const meta = extractMeta(local)
    if (!meta.source) continue
    if (meta.sync === false) {
      console.log(`   ⏭️  ${name}: sync desativado`)
      continue
    }

    try {
      const registryConfig = await loadRegistryConfig()
      const remote = await fetchRegistryText(meta.source, {
        config: registryConfig,
        scope: scopeOf(meta),
      })
      const remoteVersion = extractVersion(remote)
      const semver = compareSemver(meta.version, remoteVersion)

      if (remoteVersion && remoteVersion !== meta.version) {
        const majorTag = semver.breaking ? ' ⚠️ MAJOR' : ''
        console.log(`   🆕 ${name}: ${meta.version ?? '?'} → ${remoteVersion}${majorTag}`)
        hasUpdates = true
      } else {
        console.log(`   ✅ ${name}: atualizado (${meta.version ?? '?'})`)
      }
    } catch (err) {
      console.log(`   ❌ ${name}: falha ao buscar source — ${(err as Error).message}`)
      failures++
    }
  }

  if (hasUpdates) console.log('\n   Para atualizar: harness skill-sync')
  if (failures) reportFailures(failures)
  else if (!hasUpdates) console.log('\n   Todas as skills estão atualizadas.')
}

// ─── Merge ───────────────────────────────────────────────────────────────────

/**
 * Faz o merge do conteúdo remoto com as customizações locais.
 *
 * Preserva:
 * - Seção HARNESS:CUSTOM (entre os marcadores)
 * - Meta local: source, sync, synced_at
 *
 * Substitui pelo remote:
 * - Todo o restante do conteúdo
 * - version (atualiza para a versão remota)
 */
function mergeSkill(local: string, remote: string, localMeta: SkillMeta, name: string): string {
  // 1. Extrai customizações locais
  const customBlock = extractCustomBlock(local)

  // 2. Injeta meta local no remote (preserva source, sync; atualiza synced_at)
  const remoteVersion = extractVersion(remote)
  const source = keepLocalFrontmatter(renameInFrontmatter(remote, name), local)
  const merged = injectLocalMeta(source, {
    source: localMeta.source,
    version: remoteVersion ?? localMeta.version,
    synced_at: today(),
    sync: localMeta.sync ?? true,
    registry_ref: localMeta.registry_ref,
  })

  // 3. Injeta o bloco de customização no remote
  return injectCustomBlock(merged, customBlock)
}

// ─── Manipulação de CUSTOM ───────────────────────────────────────────────────

function extractCustomBlock(content: string): string {
  const start = content.indexOf(CUSTOM_START)
  const end   = content.indexOf(CUSTOM_END)

  if (start === -1 || end === -1) return ''
  return content.slice(start + CUSTOM_START.length, end).trim()
}

function injectCustomBlock(content: string, custom: string): string {
  const startIdx = content.indexOf(CUSTOM_START)
  const endIdx   = content.indexOf(CUSTOM_END)

  if (startIdx !== -1 && endIdx !== -1) {
    // Substitui bloco existente
    return (
      content.slice(0, startIdx + CUSTOM_START.length) +
      (custom ? `\n${custom}\n` : '\n') +
      content.slice(endIdx)
    )
  }

  // Adiciona seção de customização no final se não existir
  const section = `\n## Customizações do projeto\n\n${CUSTOM_START}\n${custom || ''}\n${CUSTOM_END}\n`
  return content.trimEnd() + section
}

// ─── Output ───────────────────────────────────────────────────────────────────

function printSyncResults(results: SyncResult[], dryRun: boolean): void {
  console.log(dryRun ? '🔍 Dry-run — nenhum arquivo será alterado\n' : '')

  let updated = 0

  for (const r of results) {
    switch (r.status) {
      case 'updated':
        console.log(`✅ ${r.skill}: ${r.fromVersion ?? '?'} → ${r.toVersion ?? '?'}${dryRun ? ' (dry-run)' : ''}`)
        if (r.backup) console.log(backupNotice(r.backup, dryRun))
        updated++
        break
      case 'up-to-date':
        console.log(`   ${r.skill}: já atualizado (${r.fromVersion})`)
        break
      case 'disabled':
        console.log(`   ⏭️  ${r.skill}: sync desativado`)
        break
      case 'no-source':
        break // skill local — silencioso
      case 'error':
        console.log(`   ❌ ${r.skill}: ${r.error}`)
        break
    }
  }

  if (updated > 0 && !dryRun) {
    console.log(`\n✨ ${updated} skill(s) atualizada(s). Rode "harness sync" para regenerar os adapters.`)
  }

  const failures = results.filter(r => r.status === 'error').length
  if (failures) reportFailures(failures)
  else if (updated === 0) {
    console.log('\n   Todas as skills estão atualizadas.')
  }
}

function reportFailures(failures: number): void {
  console.log(`\n⚠️  ${failures} não puderam ser verificadas.`)
  process.exitCode = 1
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function scopeOf(meta: SkillMeta): string | null {
  if (!meta.registry_ref) return null
  try {
    return parsePackageRef(meta.registry_ref).scope
  } catch {
    return null
  }
}

async function logChangelogIfPresent(
  sourceUrl: string | undefined,
  config: Awaited<ReturnType<typeof loadRegistryConfig>>,
  meta: SkillMeta,
): Promise<void> {
  if (!sourceUrl) return
  const changelogUrl = resolveSkillChangelogUrl(sourceUrl)
  if (!changelogUrl) return
  try {
    const body = await fetchRegistryText(changelogUrl, {
      config,
      scope: scopeOf(meta),
    })
    const preview = body.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim().split('\n').slice(0, 12).join('\n')
    console.log(`\n   CHANGELOG (preview):\n${preview}\n`)
  } catch {
    // optional file
  }
}

async function listSkillDirs(): Promise<string[]> {
  const { readdir } = await import('fs/promises')
  try {
    const entries = await readdir(skillsDir(), { withFileTypes: true })
    return entries
      .filter(e => e.isDirectory() && !e.name.startsWith('_'))
      .map(e => e.name)
  } catch {
    return []
  }
}

async function fileExists(path: string): Promise<boolean> {
  try { await access(path); return true } catch { return false }
}

function today(): string {
  return new Date().toISOString().split('T')[0]
}
