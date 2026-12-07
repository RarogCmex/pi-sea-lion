/**
 * discovery.ts tests: listing parsing (the measured chat-shaped predicate),
 * the unknowns-only overlay, the known=registered∪excluded predicate, key
 * resolution, and the never-throws fetchModels contract (fetch injected).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { describe } from "node:test";
import { fileURLToPath } from "node:url";
import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "../catalog.ts";
import { API_KEY_ENV_VAR, DEFAULT_BASE_URL } from "../models.ts";
import {
  buildOverlay,
  fetchSeaLionModels,
  parseListing,
  parseModelIds,
  resolveDiscoveryKey,
} from "../discovery.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(join(here, "fixtures", "models-listing.2026-11-26.json"), "utf8"),
);

function refreshContext(overrides: Partial<RefreshModelsContext> = {}): RefreshModelsContext {
  return {
    allowNetwork: true,
    signal: new AbortController().signal,
    publish: async () => true,
    ...overrides,
  } as RefreshModelsContext;
}

describe("parseListing", () => {
  test("the full recorded listing yields no overlay (everything is decided)", () => {
    assert.deepEqual(parseListing(fixture), []);
    // and every registered id is in the fixture as chat-shaped
    for (const id of CATALOG_BY_ID.keys()) {
      const entry = fixture.data.find((m: { id: string }) => m.id === id);
      assert.ok(entry && typeof entry.max_input_tokens === "number", `${id} in fixture with caps`);
    }
  });

  test("a synthetic future chat id becomes a candidate; non-chat modes do not", () => {
    const payload = {
      data: [
        { id: "aisingapore/Qwen-SEA-LION-v6-72B", max_input_tokens: 262144, max_output_tokens: 262144 },
        { id: "aisingapore/SEA-LION-ModernBERT-Embedding-900M", mode: "embedding", max_input_tokens: 8192, max_output_tokens: 8192 },
        { id: "BAAI/bge-reranker-v3-m3", mode: "rerank" },
        { id: "aisingapore/Gemma-SEA-LION-Guard-v3-31B", mode: "decisions", max_input_tokens: 131072, max_output_tokens: 131072 },
        { id: "aisingapore/SEA-Guard", max_input_tokens: 131072, max_output_tokens: 131072 }, // known (skipped)
        { id: "aisingapore/Qwen-SEA-LION-v5-27B", mode: "chat", max_input_tokens: 262144, max_output_tokens: 262144 }, // known (curated)
        { id: "no-caps-id" },
        { id: "  ", max_input_tokens: 1, max_output_tokens: 1 },
        { id: 42, max_input_tokens: 1, max_output_tokens: 1 },
      ],
    };
    assert.deepEqual(parseModelIds(payload), ["aisingapore/Qwen-SEA-LION-v6-72B"]);
    const overlay = buildOverlay(parseListing(payload), DEFAULT_BASE_URL);
    assert.equal(overlay.length, 1);
    assert.equal(overlay[0].id, "aisingapore/Qwen-SEA-LION-v6-72B");
    assert.equal(overlay[0].contextWindow, 262_144);
    assert.deepEqual(overlay[0].cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    assert.equal(overlay[0].reasoning, true, "Qwen family heuristic");
  });

  test("garbage payloads parse to nothing", () => {
    assert.deepEqual(parseListing(null), []);
    assert.deepEqual(parseListing({}), []);
    assert.deepEqual(parseListing({ data: "nope" }), []);
    assert.deepEqual(parseListing("string"), []);
  });
});

describe("resolveDiscoveryKey", () => {
  test("prefers the refresh credential, trimmed", () => {
    const key = resolveDiscoveryKey(
      refreshContext({ credential: { type: "api_key", key: "  sk_cred \n" } }),
      () => undefined,
    );
    assert.equal(key, "sk_cred");
  });

  test("falls back to SEA_LION_API_KEY", () => {
    const key = resolveDiscoveryKey(refreshContext(), (n) => (n === API_KEY_ENV_VAR ? " sk_env " : undefined));
    assert.equal(key, "sk_env");
  });

  test("credential wins over env; blank credential falls through to env", () => {
    const env = (n: string) => (n === API_KEY_ENV_VAR ? "sk_env" : undefined);
    assert.equal(
      resolveDiscoveryKey(refreshContext({ credential: { type: "api_key", key: "sk_cred" } }), env),
      "sk_cred",
    );
    assert.equal(
      resolveDiscoveryKey(refreshContext({ credential: { type: "api_key", key: "  " } }), env),
      "sk_env",
    );
    assert.equal(resolveDiscoveryKey(refreshContext(), () => undefined), undefined);
  });
});

describe("fetchSeaLionModels", () => {
  test("returns [] without network permission or when aborted", async () => {
    assert.deepEqual(await fetchSeaLionModels(DEFAULT_BASE_URL, refreshContext({ allowNetwork: false })), []);
    assert.deepEqual(
      await fetchSeaLionModels(DEFAULT_BASE_URL, refreshContext({ signal: AbortSignal.abort() })),
      [],
    );
  });

  test("sends Bearer key to {base}/models and overlays unknowns only", async () => {
    let seen: { url: string; authorization?: string } | undefined;
    const payload = {
      data: [
        { id: "aisingapore/Qwen-SEA-LION-v5-27B", max_input_tokens: 262144, max_output_tokens: 262144 },
        { id: "aisingapore/Qwen-SEA-LION-v6-72B", max_input_tokens: 262144, max_output_tokens: 262144 },
      ],
    };
    const fetchImpl = (async (input: any, init?: any) => {
      seen = { url: String(input), authorization: init?.headers?.authorization };
      return new Response(JSON.stringify(payload), { status: 200 });
    }) as unknown as typeof fetch;
    const globalRef = globalThis.fetch;
    globalThis.fetch = fetchImpl;
    try {
      const overlay = await fetchSeaLionModels(
        DEFAULT_BASE_URL,
        refreshContext({ credential: { type: "api_key", key: "sk_k" } }),
      );
      assert.equal(seen?.url, "https://api.sea-lion.ai/v1/models");
      assert.equal(seen?.authorization, "Bearer sk_k");
      assert.equal(overlay.length, 1);
      assert.equal(overlay[0].id, "aisingapore/Qwen-SEA-LION-v6-72B");
    } finally {
      globalThis.fetch = globalRef;
    }
  });

  test("never throws: non-OK, garbage JSON and network errors all degrade to []", async () => {
    const globalRef = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
      assert.deepEqual(await fetchSeaLionModels(DEFAULT_BASE_URL, refreshContext()), []);

      globalThis.fetch = (async () => new Response("{not json", { status: 200 })) as unknown as typeof fetch;
      assert.deepEqual(await fetchSeaLionModels(DEFAULT_BASE_URL, refreshContext()), []);

      globalThis.fetch = (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch;
      assert.deepEqual(await fetchSeaLionModels(DEFAULT_BASE_URL, refreshContext()), []);
    } finally {
      globalThis.fetch = globalRef;
    }
  });
});
