import type Anthropic from "@anthropic-ai/sdk";
import {
  DEADLINE_MS,
  EXTRACTION_JSON_SCHEMA,
  ExtractionSchema,
  listMcpTools,
  MAX_TURNS,
  systemPrompt,
  userPrompt,
} from "./extraction";
import type { McpToolbox } from "./toolbox";
import type { Extraction, Member, ParseExpenseRequest } from "./types";

// Con Claude, la respuesta final es texto con salida estructurada (JSON schema).
const SYSTEM = systemPrompt("Tu respuesta final es solo el JSON pedido.");

/**
 * Loop de tool use con Claude (LLM_PROVIDER=anthropic): Claude decide qué tools
 * usar, el orquestador las ejecuta contra el servidor MCP y le devuelve los
 * resultados, hasta que Claude entrega el JSON final.
 */
export async function extractWithClaude(
  anthropic: Anthropic,
  model: string,
  toolbox: McpToolbox,
  req: ParseExpenseRequest,
  members: Member[],
): Promise<Extraction> {
  const tools: Anthropic.Beta.BetaTool[] = (await listMcpTools(toolbox)).map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
  }));
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: userPrompt(req, members) }];
  const signal = AbortSignal.timeout(DEADLINE_MS);

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await anthropic.beta.messages.create(
      {
        model,
        max_tokens: 16000,
        // Si el modelo rechaza el texto, la API reintenta sola con otro modelo
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: {
          effort: "medium",
          format: { type: "json_schema", schema: EXTRACTION_JSON_SCHEMA },
        },
        cache_control: { type: "ephemeral" },
        system: SYSTEM,
        tools,
        messages,
      },
      { signal, maxRetries: 1 },
    );

    if (response.stop_reason === "refusal") throw new Error("El modelo rechazó el texto");
    if (response.stop_reason === "max_tokens") throw new Error("La respuesta del modelo quedó cortada");

    const toolUses = response.content.filter(
      (block): block is Anthropic.Beta.BetaToolUseBlock => block.type === "tool_use",
    );
    messages.push({ role: "assistant", content: response.content });

    if (response.stop_reason === "pause_turn") continue;

    if (toolUses.length === 0) {
      const text = response.content
        .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
        .map((block) => block.text)
        .join("");
      return ExtractionSchema.parse(JSON.parse(text));
    }

    const results = await Promise.all(
      toolUses.map(async (use): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
        const { text, isError } = await toolbox.callTool(use.name, use.input as Record<string, unknown>);
        return { type: "tool_result", tool_use_id: use.id, content: text, is_error: isError };
      }),
    );
    messages.push({ role: "user", content: results });
  }

  throw new Error(`El modelo no terminó en ${MAX_TURNS} turnos`);
}
