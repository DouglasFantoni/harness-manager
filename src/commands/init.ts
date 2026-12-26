import { writeFile, readFile, access } from 'fs/promises'
import { resolve, dirname, relative } from 'path'
import { fileURLToPath } from 'url'
import { detectProject } from '../detector/index.js'
import { updateGitignore } from '../gitignore.js'
import { OutputWriter } from '../safe-write.js'
import { copyScaffold } from '../scaffold-copy.js'
import { linkIgnoreEntries, linkSkills, printLinkResults } from '../skills-link.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCAFFOLD = resolve(__dirname, '../../scaffold')

function link(label: string, absolutePath: string): string {
  if (!process.stdout.isTTY) return label
  return `\x1b]8;;file://${absolutePath}\x07${label}\x1b]8;;\x07`
}

function getRoot() { return process.cwd() }
function harnessDir() { return resolve(getRoot(), '.harness') }

export async function runInit(args: string[]): Promise<void> {
  const force = args.includes('--force')

  console.log('🪢  AI Harness — init\n')

  // 1. Verifica se já existe
  const alreadyExists = await fileExists(harnessDir())
  if (alreadyExists && !force) {
    console.log('⚠️  .harness/ já existe neste projeto.')
    console.log('   Use --force para atualizar os arquivos do scaffold (com backup).')
    console.log('   core/, memory/, evolution/, specs/ e a configuração são preservados.')
    console.log('   Para apenas regenerar adapters: harness sync\n')
    return
  }

  // 2. Copia o scaffold
  console.log('📁 Copiando scaffold...')

  if (!(await fileExists(SCAFFOLD))) {
    throw new Error(`Scaffold não encontrado em: ${SCAFFOLD}`)
  }

  const writer = await OutputWriter.open(getRoot(), { dryRun: false })
  const copied = await copyScaffold(SCAFFOLD, harnessDir(), writer)
  await writer.save()
  console.log('   ✅ Estrutura base criada')
  if (alreadyExists) {
    copied.updated.forEach(f => console.log(`   atualizado: .harness/${f}`))
    copied.preserved.forEach(f => console.log(`   preservado: .harness/${f}`))
    if (copied.backupDir) console.log(`   cópia de segurança em ${relative(getRoot(), copied.backupDir)}`)
  }
  console.log()

  // 3. Cria symlinks (ou cópias no Windows) para as ferramentas de AI
  const ignoreEntries = await runSkillsLink()

  // 4. Detecta o projeto e gera project-details.json
  const detailsPath = resolve(harnessDir(), 'project-details.json')
  const detailsExists = await fileExists(detailsPath)

  if (!detailsExists) {
    console.log('🔍 Detectando projeto...')
    const { details, reviewHints } = await detectProject()

    await writeFile(detailsPath, JSON.stringify(details, null, 2), 'utf-8')
    console.log(`   ✅ ${link('.harness/project-details.json', detailsPath)} gerado\n`)

    await patchPackageJson()
    await patchGitignore(ignoreEntries)

    console.log('─────────────────────────────────────────')
    console.log(`⚠️  REVISE ${link('.harness/project-details.json', detailsPath)} antes de continuar:\n`)
    reviewHints.forEach(hint => console.log(`   • ${hint}`))
    console.log('\n💡  Próximos passos:\n')
    console.log('   1. Revise .harness/project-details.json')
    console.log('   2. Use a IA para popular o harness automaticamente:')
    console.log('      → Abra o Claude Code ou Cursor em modo agente')
    console.log('      → Digite: /setup')
    console.log('      → A IA orquestra tudo: glossário, regras, armadilhas e skills')
    console.log('\n   Ou enriqueça manualmente passo a passo:')
    console.log('      harness prompt init-enrich')
    console.log('      harness prompt glossary-generate')
    console.log('      harness prompt rules-generate')
    console.log('\n   Quando estiver pronto: harness sync')
    console.log('─────────────────────────────────────────\n')
  } else {
    console.log('ℹ️  project-details.json já existe — mantido sem alterações\n')
    await patchPackageJson()
    await patchGitignore(ignoreEntries)
    console.log('✅ Pronto. Rode: harness sync\n')
  }

  // 5. Dica de performance
  console.log('⚡ Dicas de performance: https://github.com/DouglasFantoni/harness-manager/blob/main/PERFORMANCE.md\n')
}

// ─── Skills Link ─────────────────────────────────────────────────────────────

async function runSkillsLink(): Promise<string[]> {
  // Read skills config from the scaffold that was just copied
  const configPath = resolve(harnessDir(), 'harness.config.json')
  let skillsSource = '.harness/skills'
  let skillsTargets = ['.claude/skills', '.cursor/skills', '.github/skills']

  try {
    const config = JSON.parse(await readFile(configPath, 'utf-8'))
    // config própria sem a chave `skills`: o projeto não quer links
    if (!config.skills) return []
    if (config.skills.source) skillsSource = config.skills.source
    if (Array.isArray(config.skills.targets)) skillsTargets = config.skills.targets
  } catch {
    // use defaults if config not readable yet
  }

  const results = await linkSkills({
    projectRoot: getRoot(),
    source: skillsSource,
    targets: skillsTargets,
    dryRun: false,
  })

  printLinkResults(getRoot(), results, false)
  return linkIgnoreEntries(getRoot(), results)
}

// ─── Patches ─────────────────────────────────────────────────────────────────

async function patchPackageJson(): Promise<void> {
  const pkgPath = resolve(getRoot(), 'package.json')

  let pkg: Record<string, unknown>
  try {
    pkg = JSON.parse(await readFile(pkgPath, 'utf-8'))
  } catch {
    console.warn('⚠️  package.json não encontrado — pulando patch')
    return
  }

  const scripts = (pkg.scripts ?? {}) as Record<string, string>
  const devDeps = (pkg.devDependencies ?? {}) as Record<string, string>

  let changed = false

  if (!('@ai-harness/cli' in devDeps) && !('@ai-harness/sync' in devDeps)) {
    devDeps['@ai-harness/cli'] = 'latest'
    pkg.devDependencies = devDeps
    changed = true
  }

  if (!scripts['harness:sync']) {
    scripts['harness:sync'] = 'harness sync'
    pkg.scripts = scripts
    changed = true
  }

  if (!scripts['harness:init']) {
    scripts['harness:init'] = 'harness init'
    pkg.scripts = scripts
    changed = true
  }

  if (changed) {
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8')
    console.log(`   ✅ ${link('package.json', pkgPath)} atualizado`)
  } else {
    console.log(`   ✅ ${link('package.json', pkgPath)} já configurado`)
  }
}

async function patchGitignore(entries: string[]): Promise<void> {
  const path = resolve(getRoot(), '.gitignore')
  const status = await updateGitignore(getRoot(), entries, { create: true, dryRun: false })
  const label = status === 'unchanged' || status === 'skipped' ? 'já configurado' : 'atualizado'
  console.log(`   ✅ ${link('.gitignore', path)} ${label}`)
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
