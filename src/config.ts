import type Anthropic from "@anthropic-ai/sdk";
import type Groq from "groq-sdk";

export type LlmMode = "llm" | "fallback";
export type LlmProvider = "groq" | "anthropic";

/** Modelo por defecto de cada proveedor (se cambia con LLM_MODEL). */
export const DEFAULT_MODELS: Record<LlmProvider, string> = {
  groq: "openai/gpt-oss-120b",
  anthropic: "claude-opus-5-5",
};

export interface Config {
  port: number;
  bffInternalUrl: string;
  internalApiKey: string;
  llmMode: LlmMode;
  llmProvider: LlmProvider;
  llmModel: string;
  /** URL del propio servidor MCP; se completa al empezar a escuchar. */
  mcpUrl: string;
  /** Solo para los tests: clientes apuntando a APIs falsas. */
  anthropic?: Anthropic;
  groq?: Groq;
}

const DEV_INTERNAL_KEY = "dev-internal-key";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  let internalApiKey = env.INTERNAL_API_KEY ?? "";
  if (!internalApiKey) {
    if (env.NODE_ENV === "production") {
      throw new Error("Falta la variable de entorno INTERNAL_API_KEY");
    }
    console.warn("INTERNAL_API_KEY no definida: se usa la de desarrollo");
    internalApiKey = DEV_INTERNAL_KEY;
  }

  const llmProvider: LlmProvider = env.LLM_PROVIDER === "anthropic" ? "anthropic" : "groq";
  const port = Number(env.PORT ?? 3001);
  return {
    port,
    bffInternalUrl: env.BFF_INTERNAL_URL ?? "http://localhost:3000",
    internalApiKey,
    llmMode: env.LLM_MODE === "llm" ? "llm" : "fallback",
    llmProvider,
    llmModel: env.LLM_MODEL || DEFAULT_MODELS[llmProvider],
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
  };
}
