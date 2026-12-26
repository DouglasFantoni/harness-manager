# Changelog

Todas as mudanças notáveis neste projeto serão documentadas aqui.

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.0.0/),
e este projeto adere ao [Semantic Versioning](https://semver.org/lang/pt-BR/).

---

## [Não publicado]

### Adicionado
- `harness doctor`: diagnóstico somente leitura da instalação, com como resolver cada achado; sai com 1 em erro (`--strict` inclui avisos; `--json` para máquinas)

### Segurança
- `GITHUB_TOKEN` e tokens de registry só vão para o destino certo, por HTTPS
- `init` não adiciona mais dependência ao `package.json` (o nome no npm é de terceiro); aviso para quem já a tem
- Projeto marcado como privado; a tag gera GitHub Release com o `.tgz`

### Corrigido
- `init`/`sync` preservam skills, `CLAUDE.md`, regras do Cursor e `hooks.json` existentes
- `init --force` preserva memória, regras, specs e configuração
- `sync --watch` não entra em laço e encerra com Ctrl+C
- `--help` não executa o comando; flag desconhecida e `--only` errado falham
- Mirrors não apagam a pasta inteira nem gravam dentro de `.harness/`
- Skills remotas sem Meta, falhas de verificação, placeholders crus, hooks acima do orçamento

### Alterado
- Um link por skill em vez de um link da pasta
- Conteúdo gerado em bloco delimitado; `CLAUDE.md` e `.cursor/rules/` saem do `.gitignore` gerado
- Comandos do Claude Code em `.claude/commands/harness/` (`/harness:*`)
- Hooks padrão menores; o sync não altera mais `SKILL.md` nem rule packs

### Migração
- Links antigos de pasta inteira continuam valendo
- `CLAUDE.md` no formato antigo vira bloco automaticamente; cópias em `.harness/.state/backups/`
- Se o `init` antigo adicionou `@ai-harness/cli` ao seu `package.json`, remova
- Se o `.gitignore` antigo ignora `CLAUDE.md`, `.cursor/rules/` ou pastas de skills com conteúdo seu, o `sync` avisa quais linhas remover

---

## [1.0.0] — 2025

### Adicionado
- Scaffold completo com hooks, skills, commands, memory e evolution
- CLI `harness sync` — gera adapters para Cursor, Claude Code e Copilot
- CLI `harness init` — detecta o projeto e bootstrapa o harness automaticamente
- Detector de stack (NestJS, Next.js, React, Prisma, Docker, etc.)
- Resolução de `{{placeholders}}` via `project-details.json`
- Geração automática de `core/context.md`
- Adapters: Cursor (`.mdc`), Claude Code (`CLAUDE.md`), Copilot (`copilot-instructions.md`)
- 7 slash commands: `/review`, `/explain`, `/refactor`, `/test`, `/fix`, `/audit`, `/harness-update`
- Skill `_self-update` com safeguards para evolução supervisionada
- Exports públicos como lib TypeScript (`runSync`, `runInit`, tipos)
