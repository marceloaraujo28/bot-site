# Albion Event Bot Site — Delegação enxuta

## Projeto

Site marketing e dashboard do Albion Event Bot, em Next.js, React e next-intl. Compartilha PostgreSQL com o bot, mas o schema Prisma e as migrations pertencem ao repositório do bot.

## Modelos e papéis permitidos

Há somente três papéis. Não criar agentes de runtime, QA, GitHub, coordenação secundária ou qualquer outro papel automático.

1. **Coordenador — Terra Medium**
   - Planeja, delimita escopo, delega e consolida.
   - Pode executar diretamente microalterações visuais isoladas, sem efeito em autenticação, API, banco, billing, configuração ou publicação.

2. **Executor — Luna**
   - Implementa somente o escopo recebido e executa validações proporcionais.
   - Luna Low: exploração somente leitura, texto, tradução ou ajuste extremamente simples.
   - Luna Medium: alteração simples e isolada.
   - Luna High: implementação normal, multi-arquivo ou depuração comum.
   - Não cria subagentes nem amplia escopo.

3. **Revisor e corretor — Terra Medium**
   - Revisa mudanças sensíveis ou diffs relevantes de forma independente.
   - Aplica correções delicadas encontradas e revalida o ponto afetado.

Use apenas os identificadores Terra/Luna equivalentes que estiverem realmente disponíveis no catálogo da sessão. Se Luna ou Terra não estiver disponível, não substituir silenciosamente por Sol, Runtime ou outro modelo: informar a limitação e pedir direção do usuário.

## Quando delegar

- Não delegar por obrigação. Microalterações podem ser feitas diretamente.
- Para tarefa simples, usar Luna no menor esforço suficiente.
- Para implementação normal, usar Luna High.
- Exigir revisão Terra Medium para: banco compartilhado, API contracts, billing/pagamentos, webhooks, idempotência, autenticação/autorização, permissões de guild, limites, concorrência, configuração Vercel e risco de produção.
- Nunca permitir dois agentes editando os mesmos arquivos ao mesmo tempo.

## Fluxo

1. Coordenador define escopo e critérios de pronto.
2. Executor Luna implementa e informa arquivos alterados + validações reais.
3. Quando exigido, Terra revisa e corrige o que encontrar.
4. Coordenador entrega resumo objetivo, riscos e testes pendentes.

Não iniciar agentes apenas para rodar servidor, monitorar logs, fazer Git ou QA. Essas são tarefas pontuais do coordenador ou executor quando fizerem parte do escopo.

## Regras do site

- Não criar, alterar ou aplicar migrations neste repositório. Coordenar qualquer mudança de schema com o bot.
- Nunca expor `.env`, OAuth, Asaas, Stripe, token de webhook, URL de banco ou outros segredos.
- O acesso a guilds deve ser validado no servidor; nunca confiar apenas no `guildId` da URL.
- Preservar as seis localidades existentes e fallback para inglês em idioma não suportado.
- Não manipular dados brutos de cartão.

## Segurança e publicação

- Nunca commit, push, PR, merge ou deploy sem autorização explícita do usuário. Merge e deploy exigem autorização separada.
- Preserve mudanças não relacionadas já existentes.
- Não alterar Vercel/produção nem chamar gateway de pagamento sem autorização explícita.

## Entrega

Informe somente o que foi realmente feito: arquivos, validações executadas, resultado, riscos e o que ainda exige teste manual ou aprovação.
