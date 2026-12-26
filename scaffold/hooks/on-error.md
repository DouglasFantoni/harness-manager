# Hook: On-Error

> bloqueia: sim — comando, tipo, teste ou build falhou, ou saída inesperada.

Classifique antes de agir:

- Sintático (tipo, lint): corrija e rode `typecheck`
- Lógico (teste, saída errada): leia `memory/mistakes.md` antes
- Ambiental (build, dependência): entenda o ambiente antes de mexer
- Desconhecido: declare, não chute

Se o erro já está em `memory/mistakes.md`, siga a solução; se não, documente depois de resolver.

Máximo de **2 tentativas** com a mesma abordagem; na 3ª, mude a estratégia ou peça ajuda.

Nunca: remover o teste que falhou, usar `any`, ignorar erro de build, comentar código quebrado ou aplicar fix sem saber a causa.
