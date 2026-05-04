# FIX P0 — `invokeClaude()` ne propageait pas les tools

## Symptôme

Dès qu'un tenant bascule sur le provider **Claude/Anthropic** :

- L'agent WhatsApp ne déclenche plus aucune commande (`check_stock`,
  `create_order`, `request_payment`, `get_order_status`, `suggest_upsell`).
- Les campagnes bloquées, les paiements perdus, les confirmations jamais
  envoyées.
- 100 % silencieux côté logs (pas d'exception, juste un texte plat).
- Invisible en dev tant que le provider par défaut reste OpenAI.

## Cause racine

Dans `server/services/aiProviderService.ts`, les deux dispatchers
`invokeOpenAI()` et `invokeClaude()` :

1. **Ignoraient** `params.tools`, `params.tool_choice` et
   `params.response_format` lors de l'appel à l'API.
2. **Sérialisaient à plat** (`JSON.stringify`) les messages assistant qui
   portent des `tool_calls` ainsi que les messages de rôle `"tool"` →
   Claude ne voyait plus ni l'appel ni le résultat des outils.
3. **Filtraient** les `ToolUseBlock` de la réponse Anthropic (`filter c.type
   === "text"`) → la sortie ne contenait plus que du texte, jamais de
   `tool_calls`.

Conséquence : la boucle agentic dans
`whatsappAIService.ts:429` (`if (!assistantMessage.tool_calls?.length) break`)
quittait immédiatement après le premier tour, et idem pour
`whatsappOwnerAgentService.ts:594`.

## Correctif

Réécriture complète de `aiProviderService.ts` avec une couche d'adaptation
**bidirectionnelle** entre le contrat OpenAI (utilisé partout dans le code)
et le contrat Anthropic.

### Côté `invokeOpenAI`

- Propagation de `tools`, `tool_choice` (incluant les variantes `"required"`,
  `{ name }` et `{ type: "function", function: { name } }`) et
  `response_format` au SDK OpenAI v6.
- Extraction des `tool_calls` de la réponse, en distinguant les
  `ChatCompletionMessageFunctionToolCall` (seuls utilisés par l'app) des
  nouveaux `ChatCompletionMessageCustomToolCall`.

### Côté `invokeClaude`

- **Conversion entrante** OpenAI → Anthropic :
  - `system` → string `system` (concaténée).
  - `user` / `assistant` → `MessageParam` avec content blocks.
  - `assistant.tool_calls` → blocs `tool_use` (avec `id`, `name`, `input`
    correctement parsé depuis `arguments`).
  - `role:"tool" + tool_call_id` → blocs `tool_result` regroupés dans un
    seul message `user` (recommandation Anthropic).
  - Garantit que la conversation commence toujours par un message `user`.
- **Conversion des outils** : `tool.function.parameters` →
  `Anthropic.Tool.input_schema`.
- **Conversion `tool_choice`** :
  | OpenAI                          | Anthropic                  |
  | ------------------------------- | -------------------------- |
  | `"auto"`                        | `{ type: "auto" }`         |
  | `"required"`                    | `{ type: "any" }`          |
  | `"none"`                        | `tools` omis               |
  | `{ name }` / `{ type:"function" }` | `{ type: "tool", name }` |
- **`response_format`** (Anthropic n'a pas de mode JSON natif) →
  injection automatique d'une instruction system stricte.
- **Conversion sortante** Anthropic → OpenAI :
  - `tool_use` blocks → `tool_calls[]` (avec `arguments` re-sérialisés).
  - `stop_reason` mappé : `tool_use` → `tool_calls`, `end_turn` → `stop`,
    `max_tokens` → `length`, `stop_sequence` → `stop`.
  - Le code consommateur (`whatsappAIService`, `whatsappOwnerAgentService`,
    `voicePipelineService`, `agentActionService`) **n'a aucun changement à
    faire** : le contrat de retour OpenAI est conservé à l'identique.

## Validation

1. **TypeScript strict** : compilation sans erreur contre
   `@anthropic-ai/sdk@^0.92.0` et `openai@^6.31.0` (les deux versions
   déclarées dans `package.json`).
2. **Tests round-trip** (4 cas) :
   - Conversation agentic OpenAI complète → forme Anthropic correcte.
   - Réponse Anthropic avec `tool_use` → `tool_calls` OpenAI fidèles.
   - `stop_reason: "end_turn"` → `finish_reason: "stop"`.
   - Plusieurs `tool_result` consécutifs fusionnés dans **un seul** message
     `user` (conformité Anthropic).
   - Tous passent ✅.

## Bascule entre providers

Le service supporte 3 modes (déjà présents, inchangés) :

- `disabled` : toujours OpenAI.
- `manual` : l'admin choisit dans le panel via `switchActiveProvider()`.
- `auto` : circuit-breaker en mémoire (N erreurs en T sec → bascule sur le
  secondaire, retour automatique après cooldown).

Avec ce correctif, **basculer OpenAI ↔ Claude est désormais transparent** :
les boucles agentic, le function calling, les commandes WhatsApp, les
paiements Stripe et les confirmations marchent à l'identique sur les deux
providers.

## Fichiers modifiés

- `server/services/aiProviderService.ts` — réécriture complète des
  dispatchers + ajout des helpers de conversion.

Aucun autre fichier n'a besoin d'être touché : le contrat
`InvokeParams` / `InvokeResult` (`server/_core/llm.ts`) est respecté.
