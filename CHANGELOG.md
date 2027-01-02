# Changelog

Todas as mudanças notáveis neste projeto serão documentadas aqui.

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.0.0/),
e este projeto adere ao [Semantic Versioning](https://semver.org/lang/pt-BR/).

---

## [1.0.0] — 2026-12-28

Primeira versão publicada no npm, como `kit-harness`.

### Removido
- Os source maps saem do pacote publicado (apontavam para `src/`, que não vai no `.tgz`)
- O scaffold não copia mais para o projeto a spec interna `specs/harness-traces/`, que o `/harness:spec-check` analisava como se fosse do projeto. Quem já a tem pode apagar a pasta `.harness/specs/harness-traces/`

### Corrigido
- `doctor`: cópia antiga numa pasta que contém a `skills.source` volta a ser apontada; a fonte na pasta de um espelho inativo não é mais acusada de sobra
- `external-source`: avisa de links para fora alcançados por um link interno e do `project-details.json` linkado para fora

### Adicionado
- Frontmatter `name`/`description` nas skills do scaffold e da registry (1.0.1). Opcional: skills sem ele continuam funcionando e nenhum `SKILL.md` existente é alterado pelo `sync`. O espelho do Cursor usa a `description` da skill e não repete o frontmatter
- `doctor`: avisa quando um `token_env` é ignorado por causa do nome.
- `doctor`: lê `workspaces` e Dockerfiles, reconhece `npm x`/`bun x`, segue `@import` aninhado, não quebra com config malformada e não duplica `sync-blocked`.
- `sync` e `doctor` (`external-source`) avisam quando regras, contexto, glossário, comandos ou hooks são links para fora do projeto
- `doctor`: aponta sobras da cópia da pasta inteira de skills feita por versões antigas no Windows
- `fail_closed` por hook em `.harness/hooks/index.json`, para quem quer o Cursor bloqueando quando o hook falha
- `harness doctor`: diagnóstico somente leitura da instalação, com como resolver cada achado; sai com 1 em erro (`--strict` inclui avisos; `--json` para máquinas)

### Segurança
- Os hooks de prompt do Cursor deixam de usar `failClosed: true`: uma falha ou demora do hook podia impedir o envio de mensagens. O próximo `sync` atualiza o `hooks.json`
- `allowed-tools` deixa de pré-aprovar instalação, download ou execução de pacotes (`npm install x`, `go run url@latest`)
- Instruções e mensagens apontam para `kit-harness`; os nomes antigos e o `harness` do registry continuam acusados como pacotes de terceiro
- Segurança: frontmatter `---js` não é mais executado; links (inclusive pendentes) não levam gravações nem cópias para fora do projeto; `token_env` só aceita nomes `HARNESS_*` ou liberados em `HARNESS_ALLOWED_TOKEN_ENVS`; resposta vazia ou em HTML da registry é recusada.
- Segurança: `..` depois de link, `.harness/.state/` com links e skills que são link para fora (espelho do Copilot e `.mdc` do Cursor) também são barrados; o dry-run do Copilot passa a refletir o que o sync gravaria.
- `sync --dry-run` simula o mesmo conteúdo do `sync`; skill nova com `globs` já carrega no primeiro `sync`; `skill-sync`, `rule-sync`, `metrics`, `memory` e `trace` recusam flag desconhecida.
- `GITHUB_TOKEN` e tokens de registry só vão para o destino certo, por HTTPS
- `init` não adiciona mais dependência ao `package.json` (o nome no npm é de terceiro); aviso para quem já a tem
- A tag gera GitHub Release com o `.tgz`; a publicação no npm é manual
- `skill-add`, `rule-add`, `skill-sync` e `rule-sync` recusam nomes com `..`, `/` ou `\` (gravavam fora de `.harness/`)
- Links por skill não são criados fora do projeto quando a pasta de destino é um link; caminhos de configuração no estilo Windows (`..\`, `C:\`) são recusados
- Buscas remotas têm tempo limite de 30s

### Corrigido

- O hook `on-command` do Cursor nunca rodava: o `matcher` de `beforeSubmitPrompt` não é comparado com o texto do prompt. Agora não há `matcher`, e o próprio hook se limita a prompts que começam com `/`
- `doctor` não aponta como sobra uma skill que está na pasta de `skills.source`, nem arquivos da própria fonte quando ela é uma das pastas conferidas
- `skill-sync` e `rule-sync` não perdem mais edições feitas fora do bloco `HARNESS:CUSTOM`: antes de substituir, guardam cópia em `.harness/.state/backups/` (`--dry-run` avisa). Itens sem registro nesta máquina (instalados antes, ou clone novo) ganham cópia na primeira atualização
- `init`/`sync` preservam skills, `CLAUDE.md`, regras do Cursor e `hooks.json` existentes
- `init --force` preserva memória, regras, specs e configuração
- `sync --watch` não entra em laço e encerra com Ctrl+C
- `--help` não executa o comando; flag desconhecida e `--only` errado falham
- Mirrors não apagam a pasta inteira nem gravam dentro de `.harness/`
- Clone novo (sem `.harness/.state/`): `.cursor/rules/*.mdc` e `.claude/commands/harness/*.md` versionados voltam a ser atualizados pelo `sync`, com backup
- Skills remotas sem Meta, falhas de verificação, placeholders crus, hooks acima do orçamento

### Alterado
- O pacote passa a se chamar `kit-harness` (antes `@ai-harness/cli`, nome que no npm pertence a terceiro), publicado no npm. O comando `harness` continua igual e ganha o sinônimo `kit-harness`; o `.tgz` gerado é `kit-harness-<versão>.tgz`
- Um link por skill em vez de um link da pasta
- Conteúdo gerado em bloco delimitado; `CLAUDE.md` e `.cursor/rules/` saem do `.gitignore` gerado
- Comandos do Claude Code em `.claude/commands/harness/` (`/harness:*`)
- Comandos gerados citam os arquivos do harness com o prefixo `.harness/`, usam o nome real (`/harness:review`) no título e declaram `allowed-tools` só para typecheck, lint e test do projeto, em formatos conhecidos; sem permissão, o resultado diz "não executado"
- `skills/_index.md` lista também as skills que o projeto mantém em `.claude/skills`, `.cursor/skills` e `.github/skills` (só leitura; nada é movido)
- Hooks padrão menores; o sync não altera mais `SKILL.md` nem rule packs

### Migração
- Links antigos de pasta inteira continuam valendo
- `CLAUDE.md` no formato antigo vira bloco automaticamente; cópias em `.harness/.state/backups/`
- Se o `init` antigo adicionou `@ai-harness/cli` ao seu `package.json`, remova
- Se o `.gitignore` antigo ignora `CLAUDE.md`, `.cursor/rules/` ou pastas de skills com conteúdo seu, o `sync` avisa quais linhas remover

---

## Desenvolvimento inicial — 2025 (não publicado no npm)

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
