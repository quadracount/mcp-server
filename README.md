# mcp-server

Convierte un gasto escrito en texto libre en un borrador. Por ejemplo:

> Compré mercadería y útiles de aseo por 45 lucas, Diego pone 5 lucas menos porque no come carne y el resto en partes iguales

No es un chat: recibe un texto y devuelve un borrador que el usuario revisa antes de guardar. Node.js + TypeScript, `@modelcontextprotocol/sdk` y el SDK de Anthropic.

## Endpoints (puerto 3001)

Todos menos `/health` piden el header `X-Internal-Key`.

`POST /automation/parse-expense`, lo llama el BFF:

```json
{ "groupId": "g-depto", "text": "...", "paidBy": "u-martin", "requesterId": "u-martin" }
```

Devuelve un `ExpenseDraft` igual al del schema del BFF. Si el texto no tiene un monto o no se entiende, responde `422` con `{ message }`.

`POST /mcp` es el servidor MCP (Streamable HTTP, sin sesión). Las tools que leen datos del grupo usan el usuario del header `X-Requester-Id`, no un argumento, para que el LLM no pueda elegirlo.

`GET /health` es para los probes de Kubernetes.

## Tools y resources

- `lookup_group_members`: miembros del grupo, pedidos al BFF (`/internal`).
- `resolve_monetary_slang`: "45 lucas" → 45000, "5 lucas menos" → 5000 con `direction: "menos"`, "18 mil", "$12.000", "2 palos" o "2 millones" → 2000000, "medio palo" → 500000, "un millón y medio" → 1500000. Reglas, sin LLM (`src/slang.ts`). Un número chico sin unidad se entiende en lucas ("Diego pone 5 menos").
- `validate_split_consistency`: divide el total, aplica los ajustes y el redondeo de a $1, y verifica la suma (`src/split.ts`).
- Resources `group://{groupId}/members` y `group://{groupId}/balances`.

## Cómo funciona

`src/orchestrator.ts` se conecta como cliente MCP a su propio `/mcp` y:

1. Lee el resource de miembros.
2. Entiende el texto. Con `LLM_MODE=llm` lo hace un LLM: pide las tools MCP que quiera y termina con un resultado que solo tiene trozos del texto (el monto total, los ajustes, cómo se reparte). Con `LLM_MODE=fallback`, o si el LLM falla o no responde en 45 s, lo hace un parser por reglas (`src/rules.ts`).
3. Arma el borrador (`src/draft.ts`) llamando `resolve_monetary_slang` y `validate_split_consistency`. Este paso es igual en los dos modos: los montos nunca los calcula el LLM.

### Proveedores de LLM (`LLM_PROVIDER`)

- **`groq` (por defecto, plan gratuito)**: `src/llm-groq.ts`, modelo `openai/gpt-oss-120b`. Groq no permite combinar tools con salida estructurada, así que el modelo entrega el resultado llamando a la tool `entregar_extraccion` (la atiende el orquestador, no es del servidor MCP). Se usa `tool_choice: "required"` para que siempre termine así. Si la entrega no tiene la forma pedida, recibe el error y la corrige. Casos que aparecieron con la API real y se manejan:
  - Groq responde `400 tool_use_failed` cuando el modelo entrega el resultado como texto en vez de llamar a la tool: si ese texto (`failed_generation`) cumple el esquema, se acepta; si no, se repite la vuelta (hasta dos veces). Lo mismo cuando escribe mal el nombre de una tool.
  - El plan gratuito permite unos 8.000 tokens por minuto: con un `429`, el SDK espera lo que indica Groq y reintenta. Para gastar menos tokens, el primer mensaje ya trae los miembros del grupo (así no hace falta una vuelta para pedirlos) y el razonamiento va en `low`.

  Probado con Groq real: 12 de 12 textos correctos en la última serie (el de la demo, repartos entre algunas personas, alguien que no participa, montos como "12.000", "18 mil", "2 millones" o "medio palo"). Si el LLM falla, el log muestra lo que entendió.
- **`anthropic`**: `src/llm.ts`, modelo `claude-opus-5-5` con salida estructurada y `fallbacks: "default"` (si el modelo rechaza un texto, la API lo reintenta sola con otro modelo).

Lo común a los dos (instrucciones, esquema del resultado, tools MCP) está en `src/extraction.ts`, y el resultado se valida con el mismo esquema Zod. El log dice quién generó cada borrador: `Borrador generado por el LLM (groq/openai/gpt-oss-120b)` o `Borrador generado por el parser por reglas`.

## Variables de entorno

| Variable | Ejemplo |
|---|---|
| `PORT` | `3001` |
| `BFF_INTERNAL_URL` | `http://bff-gateway:3000` |
| `INTERNAL_API_KEY` | secreto |
| `LLM_MODE` | `fallback` (por defecto) o `llm` |
| `LLM_PROVIDER` | `groq` (por defecto) o `anthropic` |
| `GROQ_API_KEY` | secreto, para `groq` (gratis en https://console.groq.com) |
| `ANTHROPIC_API_KEY` | secreto, para `anthropic` |
| `LLM_MODEL` | vacío = el del proveedor (`openai/gpt-oss-120b` o `claude-opus-5-5`) |

## Correr

```bash
pnpm install --frozen-lockfile
pnpm build && pnpm start
pnpm test
```

Los tests levantan un BFF y APIs de Groq y Anthropic falsas, y prueban el texto de las "45 lucas" con las reglas y con cada proveedor.

Para probar el modo LLM con la API real, poner `LLM_MODE=llm` y `GROQ_API_KEY=...` en `infra-k8s/.env` y, desde `infra-k8s`, ejecutar `docker compose up --build -d mcp-server`. En Kubernetes: `./scripts/enable-llm.sh` (ver el README de infra-k8s).
