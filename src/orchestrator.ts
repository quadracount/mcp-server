import Anthropic from "@anthropic-ai/sdk";
import Groq from "groq-sdk";
import type { Config } from "./config";
import { buildDraft } from "./draft";
import { extractWithClaude } from "./llm";
import { extractWithGroq } from "./llm-groq";
import { extractWithRules } from "./rules";
import { McpToolbox } from "./toolbox";
import type { ExpenseDraft, Extraction, Member, ParseExpenseRequest } from "./types";

let anthropic: Anthropic | undefined;
let groq: Groq | undefined;

/** Pide la interpretación al proveedor configurado (las keys se leen del entorno). */
function extractWithLlm(
  cfg: Config,
  toolbox: McpToolbox,
  req: ParseExpenseRequest,
  members: Member[],
): Promise<Extraction> {
  if (cfg.llmProvider === "anthropic") {
    // Toma ANTHROPIC_API_KEY del entorno
    const client = cfg.anthropic ?? (anthropic ??= new Anthropic());
    return extractWithClaude(client, cfg.llmModel, toolbox, req, members);
  }
  // Toma GROQ_API_KEY del entorno
  const client = cfg.groq ?? (groq ??= new Groq());
  return extractWithGroq(client, cfg.llmModel, toolbox, req, members);
}

async function draftWithLlm(
  cfg: Config,
  toolbox: McpToolbox,
  req: ParseExpenseRequest,
  members: Member[],
): Promise<ExpenseDraft | null> {
  const llm = `${cfg.llmProvider}/${cfg.llmModel}`;
  let extraction: Extraction | undefined;
  try {
    extraction = await extractWithLlm(cfg, toolbox, req, members);
    const draft = await buildDraft(toolbox, req, members, extraction);
    console.log(`Borrador generado por el LLM (${llm})`);
    return draft;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Si el LLM respondió pero el borrador no se pudo armar, se registra lo que entendió
    const understood = extraction ? `; entendió ${JSON.stringify(extraction)}` : "";
    console.warn(`El LLM (${llm}) no resolvió el texto (${reason}${understood}); se usa el parser por reglas`);
    return null;
  }
}

/**
 * Convierte el texto en un borrador. Con LLM_MODE=llm lo interpreta el LLM
 * (Groq o Claude, según LLM_PROVIDER); si el LLM falla, o con LLM_MODE=fallback,
 * lo interpretan las reglas. En los dos casos los montos los calculan las tools MCP.
 */
export async function parseExpense(cfg: Config, req: ParseExpenseRequest): Promise<ExpenseDraft> {
  const toolbox = await McpToolbox.connect(cfg, req.requesterId);
  try {
    const members = await toolbox.readMembers(req.groupId);

    if (cfg.llmMode === "llm") {
      const draft = await draftWithLlm(cfg, toolbox, req, members);
      if (draft) return draft;
    }

    const extraction = extractWithRules(req.text, members);
    const draft = await buildDraft(toolbox, req, members, extraction);
    console.log("Borrador generado por el parser por reglas");
    return draft;
  } finally {
    await toolbox.close();
  }
}
