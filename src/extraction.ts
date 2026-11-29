import { z } from "zod";
import type { McpToolbox } from "./toolbox";
import type { Member, ParseExpenseRequest } from "./types";

// Lo que comparten los proveedores de LLM (Claude y Groq): instrucciones, la
// forma del resultado y las tools del servidor MCP. Cada proveedor solo cambia
// cómo se habla con su API y cómo se entrega el resultado final.

export const MAX_TURNS = 8;
export const DEADLINE_MS = 45_000;

const INSTRUCTIONS = `Conviertes la descripción de un gasto compartido, escrita en español de Chile, en un borrador estructurado. No conversas con nadie.

Las tools vienen del servidor MCP de QuadraCount:
- lookup_group_members: los miembros del grupo y su userId. El mensaje ya trae los miembros: úsala solo si te falta alguno.
- resolve_monetary_slang: convierte expresiones como "45 lucas" o "5 lucas menos" a pesos.
- validate_split_consistency: calcula la división y verifica que cuadre con el total.

Nunca calcules montos por tu cuenta; cualquier número sale de las tools.

En el resultado:
- description: qué se compró o pagó, corto, sin el verbo ni el monto. Ej.: "Mercadería y útiles de aseo".
- totalPhrase: el trozo del texto con el monto total, nunca vacío. Ej.: "45 lucas", "2 millones", "$12.000". Si el monto está escrito con palabras ("medio palo", "un millón y medio"), copia esas palabras.
- adjustments: una entrada por cada persona que paga distinto al resto. phrase es el trozo con el nombre y el monto (ej.: "Diego pone 5 lucas menos") y userId el de esa persona.
- participants: los userId de quienes se reparten el gasto, cuando no son todos los miembros. Si participan todos, lista vacía. Hay dos casos:
  - El texto nombra a quienes participan ("entre Camila y yo", "solo Sofía y yo"): son solo esas personas. "Yo" es quien pagó.
  - El texto deja a alguien fuera ("Diego no tomó", "Camila no comió"): son todos los miembros menos esa persona, incluido quien pagó.
- equalSplitPhrase: el trozo que dice cómo se reparte (ej.: "el resto en partes iguales"), o null.

Los trozos se copian literalmente del texto, con las mismas mayúsculas y tildes.`;

/** Instrucciones del sistema, con la forma de entregar el resultado de cada proveedor. */
export function systemPrompt(howToFinish: string): string {
  return `${INSTRUCTIONS}\n\n${howToFinish}`;
}

/**
 * El mensaje con el texto. Incluye los miembros (el orquestador ya los leyó del
 * resource MCP), así el modelo no gasta una vuelta en pedirlos: cada vuelta
 * cuenta para los límites de tokens por minuto del proveedor.
 */
export function userPrompt(req: ParseExpenseRequest, members: Member[]): string {
  const list = members.map((m) => `${m.name} (${m.userId})`).join(", ");
  return `groupId: ${req.groupId}\nMiembros: ${list}\nPagó (userId): ${req.paidBy}\nTexto: """${req.text}"""`;
}

export const ExtractionSchema = z.object({
  description: z.string(),
  totalPhrase: z.string(),
  adjustments: z.array(z.object({ phrase: z.string(), userId: z.string() })),
  participants: z.array(z.string()),
  equalSplitPhrase: z.string().nullable(),
});

/** El mismo esquema en JSON Schema, para la API del LLM. */
export const EXTRACTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    description: { type: "string" },
    totalPhrase: { type: "string" },
    adjustments: {
      type: "array",
      items: {
        type: "object",
        properties: { phrase: { type: "string" }, userId: { type: "string" } },
        required: ["phrase", "userId"],
        additionalProperties: false,
      },
    },
    participants: { type: "array", items: { type: "string" } },
    equalSplitPhrase: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["description", "totalPhrase", "adjustments", "participants", "equalSplitPhrase"],
  additionalProperties: false,
};

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Las tools que publica el servidor MCP, listas para pasárselas al LLM. */
export async function listMcpTools(toolbox: McpToolbox): Promise<McpToolDefinition[]> {
  const { tools } = await toolbox.client.listTools();
  return tools.map((tool) => {
    const { $schema: _ignored, ...schema } = tool.inputSchema as Record<string, unknown>;
    return { name: tool.name, description: tool.description ?? "", inputSchema: schema };
  });
}
