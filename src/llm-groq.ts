import { APIError, type default as Groq } from "groq-sdk";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "groq-sdk/resources/chat/completions";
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

/**
 * Groq no permite combinar tools con salida estructurada en la misma petición,
 * así que el resultado se entrega llamando a esta tool (que no es del servidor
 * MCP: la atiende el orquestador). Sus argumentos se validan con el mismo
 * esquema Zod que usa Claude.
 */
export const FINAL_TOOL = "entregar_extraccion";

const SYSTEM = systemPrompt(
  `Cuando tengas todo, entrega el resultado llamando a la tool ${FINAL_TOOL}. No respondas con texto.`,
);

/**
 * Loop de tool use con Groq (LLM_PROVIDER=groq): el modelo decide qué tools MCP
 * usar, el orquestador las ejecuta y le devuelve los resultados, hasta que el
 * modelo llama a entregar_extraccion.
 */
export async function extractWithGroq(
  groq: Groq,
  model: string,
  toolbox: McpToolbox,
  req: ParseExpenseRequest,
  members: Member[],
): Promise<Extraction> {
  const tools: ChatCompletionTool[] = [
    ...(await listMcpTools(toolbox)).map((tool) => ({
      type: "function" as const,
      function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
    })),
    {
      type: "function",
      function: {
        name: FINAL_TOOL,
        description: "Entrega el resultado final de la interpretación del texto.",
        parameters: EXTRACTION_JSON_SCHEMA,
      },
    },
  ];
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: userPrompt(req, members) },
  ];
  const signal = AbortSignal.timeout(DEADLINE_MS);
  let malformedCalls = 0;

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    let completion: Groq.Chat.Completions.ChatCompletion;
    try {
      completion = await groq.chat.completions.create(
        {
          model,
          messages,
          tools,
          // Siempre una tool: así el modelo termina con entregar_extraccion y no con texto libre
          tool_choice: "required",
          temperature: 0,
          // El razonamiento también cuenta para los tokens por minuto del plan gratuito
          reasoning_effort: "low",
          max_completion_tokens: 4096,
        },
        // Con un 429 (límite por minuto), el SDK espera lo que indica Groq y reintenta
        { signal, maxRetries: 2 },
      );
    } catch (error) {
      // Groq rechaza con 400 tool_use_failed lo que no es una llamada válida a
      // una tool. Pasa de dos formas:
      // - el modelo entrega el resultado como texto en vez de llamar a
      //   entregar_extraccion: si ese texto cumple el esquema, se acepta;
      // - el modelo escribe mal el nombre de una tool: se repite la vuelta.
      const failedGeneration = malformedToolCall(error);
      if (failedGeneration !== null) {
        const extraction = extractionFromText(failedGeneration);
        if (extraction) return extraction;
        if (malformedCalls < 2) {
          malformedCalls++;
          continue;
        }
      }
      throw error;
    }

    const choice = completion.choices[0];
    if (!choice) throw new Error("Groq no devolvió ninguna respuesta");
    if (choice.finish_reason === "length") throw new Error("La respuesta del modelo quedó cortada");

    const toolCalls = choice.message.tool_calls ?? [];
    messages.push({ role: "assistant", content: choice.message.content ?? "", tool_calls: toolCalls });

    if (toolCalls.length === 0) {
      messages.push({
        role: "user",
        content: `Entrega el resultado llamando a la tool ${FINAL_TOOL}.`,
      });
      continue;
    }

    for (const call of toolCalls) {
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: "Los argumentos no son JSON válido. Vuelve a intentarlo.",
        });
        continue;
      }

      if (call.function.name === FINAL_TOOL) {
        const parsed = ExtractionSchema.safeParse(args);
        if (parsed.success) return parsed.data;
        // Le devuelve el error para que corrija el resultado en la siguiente vuelta
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: `El resultado no tiene la forma pedida: ${parsed.error.message}`,
        });
        continue;
      }

      // (los mensajes de tool de Groq no tienen is_error: se indica en el texto)
      const { text, isError } = await toolbox.callTool(call.function.name, args);
      messages.push({ role: "tool", tool_call_id: call.id, content: isError ? `Error: ${text}` : text });
    }
  }

  throw new Error(`El modelo no terminó en ${MAX_TURNS} turnos`);
}

type GroqErrorBody = { code?: string; failed_generation?: string };

/** Si es un 400 tool_use_failed, devuelve lo que generó el modelo (o ""); si no, null. */
function malformedToolCall(error: unknown): string | null {
  if (!(error instanceof APIError) || error.status !== 400) return null;
  const raw = error.error as (GroqErrorBody & { error?: GroqErrorBody }) | undefined;
  const body = raw?.error ?? raw;
  if (body?.code !== "tool_use_failed") return null;
  return body.failed_generation ?? "";
}

/** El resultado escrito como texto, ya sea el JSON solo o como argumentos de entregar_extraccion. */
function extractionFromText(text: string): Extraction | null {
  try {
    const value = JSON.parse(text) as { name?: string; arguments?: unknown };
    const candidate = value.name === FINAL_TOOL ? value.arguments : value;
    const parsed = ExtractionSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
