# Traces de execução

Siga este arquivo ao concluir uma task enquanto `.recording` existir nesta pasta.

1. Leia `_template.json`.
2. Preencha todos os campos com o que aconteceu na task:
   - `id` e `timestamp`: data e hora no formato `YYYY-MM-DDTHH-MM-SS`
   - `tool`: `"cursor"`, `"claude-code"` ou `"copilot"`
   - `task`: descrição curta
   - `skills_loaded`, `hooks_fired`, `commands_run`, `files_modified`, `errors_encountered`: listas
   - `resolution`: como o erro principal foi resolvido (`""` se não houve)
   - `revisions_needed`: tentativas até o resultado final
   - `outcome`: `"success"`, `"partial"` ou `"failed"`
   - `typecheck_passed`, `tests_passed`: `true`, `false` ou `null` (não rodou)
   - `notes`: opcional
3. Salve em `.harness/evolution/traces/{timestamp}-{task-slug}.json`, com 2 a 4 palavras em kebab-case.

O que não conseguir determinar fica `null`, `[]` ou `""`. Nunca invente valores.
