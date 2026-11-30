import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "./config";

test("valores por defecto", () => {
  const cfg = loadConfig({ INTERNAL_API_KEY: "clave" });
  assert.equal(cfg.port, 3001);
  assert.equal(cfg.bffInternalUrl, "http://localhost:3000");
  assert.equal(cfg.internalApiKey, "clave");
  assert.equal(cfg.llmMode, "fallback");
  assert.equal(cfg.llmProvider, "groq");
  assert.equal(cfg.llmModel, "openai/gpt-oss-120b");
  assert.equal(cfg.mcpUrl, "http://127.0.0.1:3001/mcp");
});

test("modo LLM con Anthropic y otro modelo y puerto", () => {
  const cfg = loadConfig({
    INTERNAL_API_KEY: "clave",
    PORT: "4000",
    LLM_MODE: "llm",
    LLM_PROVIDER: "anthropic",
    BFF_INTERNAL_URL: "http://bff:3000",
  });
  assert.equal(cfg.llmMode, "llm");
  assert.equal(cfg.llmProvider, "anthropic");
  assert.equal(cfg.llmModel, "claude-opus-5-5");
  assert.equal(cfg.bffInternalUrl, "http://bff:3000");
  assert.equal(cfg.mcpUrl, "http://127.0.0.1:4000/mcp");

  assert.equal(loadConfig({ INTERNAL_API_KEY: "clave", LLM_MODEL: "otro" }).llmModel, "otro");
});

test("sin INTERNAL_API_KEY: clave de desarrollo, o error en producción", (t) => {
  t.mock.method(console, "warn", () => {});
  assert.equal(loadConfig({}).internalApiKey, "dev-internal-key");
  assert.throws(() => loadConfig({ NODE_ENV: "production" }), /INTERNAL_API_KEY/);
});
