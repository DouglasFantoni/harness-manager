# Project Context — kit-harness

> Gerado automaticamente pelo harness sync. Não edite manualmente.


## Stack
- **backend**: typescript, nodejs
- **infra**: github-actions, npm

## Tipo
single

## Estrutura
**Apps**: `.`

## Entry Points
- `src/cli.ts`
- `src/index.ts`

## Arquivos Críticos
- `src/commands/init.ts`
- `src/detector/index.ts`
- `src/sync.ts`
- `src/adapters/claude-code.ts`
- `src/adapters/cursor.ts`

## Paths a Ignorar
- `dist/`
- `node_modules/`
- `coverage/`
- `scaffold/`

## Packages Internos
- `.` → **kit-harness** v1.0.0

## Convenções
- **Branch**: `feat|fix|chore/{description}`
- **Commit**: conventional-commits
- **PR template**: `.github/pull_request_template.md`