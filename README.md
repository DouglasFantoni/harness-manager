# AI Harness Framework

> Um framework de contexto vivo que torna ferramentas de IA progressivamente mais inteligentes sobre o seu projeto específico — entre sessões, entre ferramentas, ao longo do tempo.

**→ [Por que isso existe](./PROBLEM.md)** — o problema que estamos resolvendo e como avaliar se estamos resolvendo de verdade  
**→ [Como funciona](./HOW_IT_WORKS.md)** — walkthrough completo do framework, do CLI e de uma sessão típica  
**→ [Dicas de performance](./PERFORMANCE.md)** — ripgrep, WSL, lazy loading e outras otimizações

---

## O que faz

- **Skills** — conhecimento especializado por domínio, carregado sob demanda. Instaláveis da registry oficial ou criadas localmente. Minificadas automaticamente para economizar tokens.
- **Rules** — regras inegociáveis organizadas em packs (TypeScript, NestJS, segurança, git). Sincronizáveis com a registry, customizáveis por projeto.
- **Hooks** — guardrails de comportamento (`pre-task`, `on-error`, `on-ambiguity`, etc.) que orientam a IA antes, durante e após cada task.
- **Slash commands** — `/review`, `/fix`, `/test`, `/refactor`, `/audit`, `/setup`, `/spec-check` e mais. Definidos uma vez, gerados para cada ferramenta.
- **Memory** — `mistakes.md`, `decisions.md` e `patterns.md` acumulam o que o projeto aprendeu ao longo do tempo.
- **Specs** — sistema de user stories com critérios de aceite rastreáveis. O `/spec-check` verifica cobertura de testes.
- **Registry oficial** — skills e rule packs mantidos centralmente, instaláveis com um comando e atualizáveis preservando customizações do projeto.
- **Auto-registro** — skills, rule packs e hooks criados localmente são detectados e registrados automaticamente no próximo sync.
- **Prompts** — templates prontos para usar com qualquer IA: `harness prompt init-enrich`, `spec-create`, `memory-summarize` e mais.
- **Sem APIs** — nenhuma chamada de IA direta. Funciona com Cursor, Claude Code, Copilot — qualquer ferramenta que lê arquivos.

---

## Instalação

O pacote se chama **`kit-harness`** e instala dois comandos equivalentes: `harness` e `kit-harness`.

**Ele ainda não está publicado no npm.** Instale a partir do código. Não use `npx` nem instale pelo nome: o registry entregaria o pacote que alguém tenha publicado com esse nome, e não este projeto. Os nomes `@ai-harness/cli`, `harness` e `harness-manager` no registry já são pacotes de terceiros.

Requer Node 18 ou superior (`sync --watch` no Linux pede Node 20).

```bash
git clone https://github.com/DouglasFantoni/harness-manager.git
cd harness-manager
npm ci
npm pack                                  # compila e gera kit-harness-1.0.0.tgz
npm install -g ./kit-harness-1.0.0.tgz    # comandos `harness` e `kit-harness` em qualquer projeto
```

Depois, dentro do seu projeto:

```bash
harness init
harness sync
```

Para instalar por projeto, aponte o gerenciador de pacotes para o arquivo gerado (ex.: `npm install -D /caminho/para/kit-harness-1.0.0.tgz`).

Para atualizar: `git pull` no clone e repita `npm ci`, `npm pack` e `npm install -g`.

Se o seu `package.json` tem `"@ai-harness/cli": "latest"` (adicionado por versões antigas do `init`), remova a dependência antes do próximo install: esse nome é de outra pessoa. O `harness sync` avisa enquanto ela estiver lá.

---

## Estrutura

```
.harness/
├── harness.config.json          ← quais IAs estão ativas e suas capacidades
├── project-details.json         ← específico do projeto (gerado no --init)
├── project-details.example.json ← template para novos projetos
│
├── core/
│   ├── context.md               ← snapshot do projeto (gerado pelo sync)
│   ├── rules.md                 ← regras globais inegociáveis
│   └── glossary.md              ← vocabulário do domínio
│
├── commands/
│   ├── _index.md                ← registry com suporte por tool
│   ├── _template.md             ← como criar um novo comando
│   ├── shared/                  ← fonte da verdade (agnóstica de IA)
│   │   ├── audit.md
│   │   ├── explain.md
│   │   ├── fix.md
│   │   ├── refactor.md
│   │   ├── review.md
│   │   ├── test.md
│   │   └── harness-update.md
│   └── generated/               ← cópia gerada pelo sync, nunca edite à mão
│       ├── cursor/
│       └── claude-code/
│
├── skills/
│   ├── _index.md                ← registry com peso de contexto estimado
│   ├── _template/
│   │   ├── SKILL.md
│   │   └── examples/
│   ├── _self-update/            ← skill especial com safeguards próprios
│   │   ├── SKILL.md
│   │   ├── rules.md
│   │   └── dry-run.md
│   └── {domain}/
│       ├── SKILL.md
│       ├── rules.md             ← restrições específicas (opcional)
│       └── examples/
│           ├── good/
│           └── bad/
│
├── hooks/
│   ├── _index.md
│   ├── pre-task.md              ← roda ANTES de qualquer task (bloqueia)
│   ├── post-task.md             ← roda APÓS task concluída
│   ├── on-error.md              ← roda quando algo falha (bloqueia)
│   ├── on-ambiguity.md          ← roda quando input é ambíguo (bloqueia)
│   ├── on-skill-load.md         ← antes de carregar qualquer skill
│   └── on-command.md            ← antes de executar slash command (bloqueia)
│
├── memory/
│   ├── decisions.md             ← ADRs (architectural decision records)
│   ├── mistakes.md              ← armadilhas conhecidas e como resolver
│   ├── patterns.md              ← padrões que funcionaram bem
│   └── sessions.md              ← log de sessões relevantes
│
├── evolution/
│   ├── feedback.md              ← feedback estruturado de cada sessão
│   ├── proposed/                ← mudanças sugeridas aguardando aprovação
│   ├── metrics.md               ← qualidade ao longo do tempo
│   └── changelog.md             ← histórico de mudanças no harness
│
└── .state/                      ← manifesto do que foi gerado e backups (fora do git)
```

---

## Primeiros passos

```bash
# 1. Bootstrapa o harness no projeto
harness init

# 2. Revisa o project-details.json gerado

# 3. Imprime prompt pronto para enriquecer com IA
harness prompt init-enrich

# 4. Abre Claude Code ou Cursor em modo agente e digita:
/harness:setup   # a IA orquestra: glossário, regras, armadilhas, skills por domínio
# no Cursor: peça para executar o fluxo /setup

# 5. Gera os adapters para as ferramentas ativas
harness sync
```

---

## O que o harness toca no seu projeto

| Caminho | Como |
|---------|------|
| `CLAUDE.md`, `.github/copilot-instructions.md` | só o bloco entre `HARNESS:GENERATED:START/END`; o resto é seu |
| `.claude/skills`, `.cursor/skills`, `.github/skills` | um link por skill (cópia no Windows); skills suas ficam, nome igual é conflito |
| `.claude/commands/harness/` | comandos gerados (`/harness:review`, `/harness:setup`, ...) |
| `.cursor/rules/*.mdc`, MCP, mirrors | só arquivos que o harness gerou |
| `.cursor/hooks.json` | troca só as entradas `_harness` (hooks de prompt, sem `failClosed`); JSON inválido não é tocado |
| `.gitignore` | só acrescenta linhas no próprio bloco |
| `package.json` | não é alterado |

Arquivo gerado e depois editado à mão ganha cópia em `.harness/.state/backups/` antes de ser regravado. `.harness/.state/` fica fora do git: num clone novo, os arquivos gerados que estiverem versionados (`.cursor/rules/*.mdc`, `.claude/commands/harness/`) são reconhecidos pelo formato e, se estiverem defasados, atualizados com cópia de segurança. `harness sync --dry-run` mostra o que seria criado, atualizado, removido ou recusado.

O `token_env` precisa começar por `HARNESS_` ou estar em `HARNESS_ALLOWED_TOKEN_ENVS` (lista separada por vírgula, definida por você no ambiente).

Tokens: `GITHUB_TOKEN` só é enviado a hosts do GitHub por HTTPS; o `token_env` de um escopo e `HARNESS_REGISTRY_TOKEN`, só às URLs configuradas em `registry`.

---

## CLI — referência

```bash
# Bootstrap e sync
harness init                    # detecta projeto, cria .harness/
harness init --force            # atualiza o scaffold (backup); preserva memória, regras e config
harness sync                    # regenera adapters para tools ativas
harness sync --dry-run          # preview sem escrever
harness sync --only cursor      # só uma tool
harness sync --force-context    # força regeneração do context.md
harness sync --watch            # observa .harness/ e re-sincroniza

# Diagnóstico (somente leitura, sem rede)
harness doctor                  # o que está errado na instalação e como resolver
harness doctor --strict         # avisos também saem com código 1 (CI)
harness doctor --json           # resultado em JSON

# Memory
harness memory status             # tokens por arquivo de memory
harness memory summarize          # prompt de condensação se acima do limite
harness memory summarize --backup # cria *.bak.md antes de editar

# Skills da registry
harness skill-add nestjs        # instala skill da registry oficial
harness skill-sync              # atualiza todas as skills com source
harness skill-sync nestjs       # atualiza skill específica
harness skill-sync --check      # mostra quais têm update disponível
harness skill-sync --dry-run    # diff sem aplicar

# Rule packs da registry
harness rule-add typescript     # instala rule pack
harness rule-add nestjs
harness rule-add security
harness rule-add git
harness rule-sync               # atualiza todos os packs
harness rule-sync --check

# Prompts prontos para IA
harness prompt --list           # lista todos os prompts disponíveis
harness prompt init-enrich      # enriquece project-details.json
harness prompt skill-create     # cria skill a partir de arquivos do domínio
harness prompt spec-create      # cria spec de feature
harness prompt spec-implement   # implementa a partir de spec
harness prompt spec-to-tests    # gera testes dos critérios de aceite
harness prompt memory-summarize # condensa memory quando crescer demais
```

### Hooks do Cursor

Os hooks gerados não usam `failClosed`: se o hook falhar ou estourar o tempo, o Cursor segue em frente. Uma resposta negativa do próprio hook continua valendo e, em `preToolUse` (`on-skill-load`), uma resposta inválida também bloqueia. Para bloquear também nas falhas, ponha `"fail_closed": true` no hook em `.harness/hooks/index.json` e rode `harness sync`.

### Links e permissões

Regras, contexto, glossário, comandos e hooks que são links para fora do projeto continuam funcionando, mas `sync` e `doctor` avisam, porque o conteúdo vai para os arquivos gerados.

`allowed-tools` só pré-aprova comandos de verificação em formatos conhecidos, como `npm test`, `pnpm lint`, `make check`, `go test ./...`, `cargo clippy` ou `tsc --noEmit`. Os demais continuam funcionando, com o pedido de permissão do Claude Code.

### `harness doctor`

Não altera nada: roda o `sync` em simulação e confere a instalação em volta dele. Cada achado traz um identificador, os caminhos e como resolver.

| Severidade | Exemplos | Código de saída |
|---|---|---|
| Erro | pacote de terceiro no `package.json`, em scripts ou workflows; config inválida; credencial em URL de registry; `sync` que falharia ou não consegue atualizar um arquivo | 1 |
| Aviso | arquivos desatualizados ou editados à mão; conflitos com arquivos seus; links quebrados; sobras de versões antigas; `context_file` que ninguém importa; contexto acima do limite | 0 (1 com `--strict`) |
| Informação | link antigo da pasta inteira de skills; glossário vazio | 0 |

No CI, sem os arquivos gerados no git, rode `harness sync` antes de `harness doctor --strict`. Num clone novo, gerados versionados e defasados aparecem como `unrecorded-generated`: o `sync` os atualiza, com cópia de segurança.

---

## Registry oficial

Skills e rule packs mantidos centralmente e otimizados com o tempo.

**Skills:**

| Comando | Domínio | Globs automáticos |
|---------|---------|-------------------|
| `harness skill-add nestjs` | backend | `**/*.service.ts`, `**/*.controller.ts`, `**/*.module.ts` |
| `harness skill-add nextjs` | frontend | `**/app/**/*.tsx`, `**/components/**/*.tsx` |
| `harness skill-add payroll` | domínio | `**/*.payroll.ts` |

**Rule packs:**

| Comando | Cobre |
|---------|-------|
| `harness rule-add typescript` | Tipos, imports, nullability, async |
| `harness rule-add nestjs` | Estrutura, providers, DTOs, exceptions |
| `harness rule-add security` | Dados sensíveis, auth, inputs, APIs |
| `harness rule-add git` | Commits, branches, PRs |

---

## Customização

Skills e rule packs têm uma seção protegida que o sync nunca sobrescreve:

```markdown
## Customizações do projeto

<!-- HARNESS:CUSTOM:START -->
- Regras específicas do seu projeto aqui
<!-- HARNESS:CUSTOM:END -->
```

O resto do arquivo vem da registry. Se você editou fora dessa seção, `skill-sync` e `rule-sync` guardam o arquivo anterior em `.harness/.state/backups/` antes de substituir (o `--dry-run` avisa quais). Sem registro nesta máquina (item instalado por versão anterior, ou clone novo), a cópia é feita na primeira atualização, por segurança.

Para desativar o sync de um item, defina `sync: false` no `## Meta`.

---

## Caminho inverso — auto-registro

Crie skills, rule packs ou hooks manualmente e o sync os detecta automaticamente:

```bash
mkdir .harness/skills/meu-dominio
vim .harness/skills/meu-dominio/SKILL.md

harness sync
# 🆕 skill detectada e registrada: meu-dominio (backend)
```

O sync registra o item local com `sync: false` no `index.json`, sem alterar o arquivo.

Comece o `SKILL.md` com frontmatter, para a ferramenta saber quando usar a skill:

```markdown
---
name: meu-dominio
description: "O que a skill faz e quando usar"
---
```

Skills sem frontmatter continuam funcionando. O `sync` não o acrescenta; escreva você mesmo (nas skills padrão, `harness init --force` traz a versão com frontmatter, com backup).

---

## Specs (SDD)

```bash
harness prompt spec-create      # cria spec a partir de uma ideia
harness prompt spec-implement   # implementa cobrindo critérios de aceite
harness prompt spec-to-tests    # gera testes mapeados nos critérios

# No agente:
/spec-check                     # verifica cobertura de todos os critérios
/spec-check --feature login     # verifica feature específica
/spec-check --fix               # sugere testes faltantes
```

---

## Otimização de tokens

O sync reporta métricas reais usando `js-tiktoken`:

```
⚡ 3 skill(s) minificada(s) — 3161 → 2586 tokens (-18%)
```

- **`SKILL.min.md`** gerado automaticamente — remove Meta, Checklist e Referências (30-50% de redução)
- **Lazy loading por glob** — Cursor carrega skills só quando o arquivo aberto corresponde ao padrão
- **Budget de contexto no sync** — alerta se hooks ultrapassam 20% do `context_tokens_est` de cada tool ativa
- **`harness memory status`** — contagem de tokens em `mistakes.md`, `patterns.md`, `decisions.md`
- **`harness memory summarize`** — imprime o prompt de condensação quando memory passa do limite (padrão: 1200/file, 3000 total)
- **`harness sync --watch`** — re-sincroniza adapters quando `.harness/` muda (útil ao editar skills/hooks)
- **`harness prompt memory-summarize`** — mesmo prompt, sem checagem de threshold

---

## Estrutura

```
.harness/
├── harness.config.json       ← ferramentas ativas
├── project-details.json      ← dados do projeto
├── core/
│   ├── context.md            ← gerado pelo sync
│   ├── rules.md              ← regras globais
│   ├── glossary.md           ← vocabulário do domínio
│   └── rules/                ← rule packs instalados
├── skills/
│   ├── index.json            ← registry (fonte de verdade)
│   └── {domain}/SKILL.md
├── hooks/
│   ├── index.json            ← registry (fonte de verdade)
│   └── pre-task.md, on-error.md ...
├── commands/
│   ├── index.json            ← registry (fonte de verdade)
│   └── shared/review.md, fix.md ...
├── specs/
│   └── {feature}/spec.md
├── memory/
│   ├── decisions.md
│   ├── mistakes.md
│   └── patterns.md
├── evolution/
│   └── proposed/
└── prompts/
    └── init-enrich.md, spec-create.md ...
```

---

## Ferramentas suportadas

| Capacidade | Cursor | Claude Code | Copilot |
|------------|--------|-------------|---------|
| Slash commands | ✅ | ✅ | ❌ |
| Lazy loading por glob | ✅ | ✅ | ❌ |
| MCP servers | ✅ | ✅ | ❌ |
| Context budget | ~8k tokens | ~20k tokens | ~3k tokens |

---

## O que não faz

- Não faz chamadas de API de IA — sem chaves, sem custos, sem lock-in
- Não substitui testes, code review ou documentação — complementa
- Não é autônomo — a IA sugere, humanos aprovam
- Não está preso a nenhum provedor — funciona com qualquer ferramenta que lê arquivos

---

## Licença

MIT — © 2025 Douglas Fantoni
