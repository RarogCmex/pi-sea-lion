/**
 * models.ts unit tests: base-url resolution, entryToModel wiring (compat,
 * thinking gating, zero cost), buildModels coverage, and the discovery-overlay
 * shape for unknown ids.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { CATALOG, CATALOG_BY_ID, SEA_LION_THINKING_LEVELS } from "../catalog.ts";
import {
  API_KEY_ENV_VAR,
  BASE_URL_ENV_VAR,
  CHAT_COMPAT,
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  buildModels,
  entryToModel,
  guessThinking,
  resolveBaseUrl,
  unknownModelToModel,
} from "../models.ts";

describe("resolveBaseUrl", () => {
  test("defaults to the gateway's /v1 endpoint", () => {
    assert.equal(resolveBaseUrl(() => undefined), DEFAULT_BASE_URL);
    assert.equal(DEFAULT_BASE_URL, "https://api.sea-lion.ai/v1");
  });

  test("SEA_LION_BASE_URL wins, trimmed and without trailing slashes", () => {
    assert.equal(
      resolveBaseUrl((n) => (n === BASE_URL_ENV_VAR ? "  https://proxy.example.com/sl/v1///  " : undefined)),
      "https://proxy.example.com/sl/v1",
    );
  });

  test("a blank override is ignored", () => {
    assert.equal(resolveBaseUrl((n) => (n === BASE_URL_ENV_VAR ? "   " : undefined)), DEFAULT_BASE_URL);
  });

  test("env var names are stable (README + errors.ts depend on them)", () => {
    assert.equal(API_KEY_ENV_VAR, "SEA_LION_API_KEY");
    assert.equal(BASE_URL_ENV_VAR, "SEA_LION_BASE_URL");
    assert.equal(PROVIDER_ID, "sea-lion");
  });
});

describe("entryToModel", () => {
  test("wires provider id, api, baseUrl and the chat compat block", () => {
    const model = entryToModel(CATALOG_BY_ID.get("aisingapore/Qwen-SEA-LION-v5-27B")!, DEFAULT_BASE_URL);
    assert.equal(model.provider, PROVIDER_ID);
    assert.equal(model.id, "aisingapore/Qwen-SEA-LION-v5-27B");
    assert.equal(model.api, "openai-completions");
    assert.equal(model.baseUrl, DEFAULT_BASE_URL);
    assert.deepEqual(model.compat, CHAT_COMPAT);
    assert.equal(model.compat?.maxTokensField, "max_tokens");
    assert.equal(model.compat?.thinkingFormat, "chat-template");
    assert.deepEqual(model.compat?.chatTemplateKwargs, { enable_thinking: { $var: "thinking.enabled" } });
    assert.equal(model.compat?.supportsReasoningEffort, false, "reasoning_effort measured a no-op 2026-11-26");
    assert.equal(model.compat?.supportsStore, false);
    assert.equal(model.compat?.supportsDeveloperRole, false);
    assert.equal(model.compat?.supportsLongCacheRetention, false, "pinned off: completions default is true");
  });

  test("reasoning models carry the map; Gemma carries none", () => {
    const qwen = entryToModel(CATALOG_BY_ID.get("aisingapore/Qwen-SEA-LION-v4.5-27B-IT")!, DEFAULT_BASE_URL);
    assert.equal(qwen.reasoning, true);
    assert.deepEqual(qwen.thinkingLevelMap, SEA_LION_THINKING_LEVELS);
    const gemma = entryToModel(CATALOG_BY_ID.get("aisingapore/Gemma-SEA-LION-v4-27B-IT")!, DEFAULT_BASE_URL);
    assert.equal(gemma.reasoning, false);
    assert.equal(gemma.thinkingLevelMap, undefined, "a map next to reasoning:false contradicts itself");
  });

  test("unpriced entries publish zero cost with the note kept in the catalog", () => {
    for (const entry of CATALOG) {
      const model = entryToModel(entry, DEFAULT_BASE_URL);
      assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, entry.id);
      assert.ok(entry.priceNote, `${entry.id} priceNote`);
    }
  });

  test("windows/caps come straight from the catalog entry", () => {
    const model = entryToModel(CATALOG_BY_ID.get("aisingapore/Qwen-SEA-LION-v5-397B-A17B-Plus-NVFP4")!, DEFAULT_BASE_URL);
    assert.equal(model.contextWindow, 262_144);
    assert.equal(model.maxTokens, 32_768);
  });

  test("buildModels covers the whole catalog on the given baseUrl", () => {
    const models = buildModels("https://proxy.example.com/v1");
    assert.equal(models.length, CATALOG.length);
    for (const m of models) {
      assert.equal(m.baseUrl, "https://proxy.example.com/v1");
      assert.equal(m.provider, PROVIDER_ID);
      assert.deepEqual(m.input, ["text"]);
    }
  });
});

describe("unknownModelToModel (discovery overlay shape)", () => {
  test("zero cost, listing caps, text-only, family-guessed thinking", () => {
    const m = unknownModelToModel("aisingapore/Qwen-SEA-LION-v6-72B", DEFAULT_BASE_URL, 262_144);
    assert.deepEqual(m.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    assert.equal(m.contextWindow, 262_144);
    assert.equal(m.maxTokens, 4_096, "listing max_output_tokens is not trusted as an output ceiling — conservative estimate");
    assert.equal(m.reasoning, true);
    assert.deepEqual(m.thinkingLevelMap, SEA_LION_THINKING_LEVELS);
    assert.deepEqual(m.input, ["text"]);

    const other = unknownModelToModel("aisingapore/Gemma-SEA-LION-v5-27B-IT", DEFAULT_BASE_URL);
    assert.equal(other.reasoning, false);
    assert.equal(other.thinkingLevelMap, undefined);
    assert.equal(other.contextWindow, 32_768, "floor when the listing has no caps");
  });

  test("guessThinking matches the supports_reasoning families", () => {
    assert.equal(guessThinking("aisingapore/Qwen-SEA-LION-v6-72B").kind, "chat-template");
    assert.equal(guessThinking("aisingapore/Nemotron-SEA-LION-v5-32B").kind, "chat-template");
    assert.equal(guessThinking("aisingapore/Gemma-SEA-LION-v4-27B-IT").kind, "none");
  });
});
