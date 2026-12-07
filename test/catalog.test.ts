/**
 * Catalog invariants — test the data, not just the functions that read it.
 *
 * The fixture test/fixtures/models-listing.2026-11-26.json is the verbatim
 * `GET /v1/models` body recorded on the live gateway (KEY1, 2026-11-26), so
 * the "curated catalog == measured reality" regression fails in CI with no key.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { describe } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CATALOG,
  CATALOG_BY_ID,
  EXCLUDED_RE,
  NON_CHAT_MODES,
  SEA_LION_THINKING_LEVELS,
  SKIP_MODEL_IDS,
  isKnownId,
  isKnownListingEntry,
  normalizeModelId,
} from "../catalog.ts";

const here = dirname(fileURLToPath(import.meta.url));
const listing = JSON.parse(
  readFileSync(join(here, "fixtures", "models-listing.2026-11-26.json"), "utf8"),
) as {
  data: {
    id: string;
    mode?: string;
    max_input_tokens?: number;
    max_output_tokens?: number;
  }[];
};

/** The listing's own definition of a chat-served language model candidate. */
const chatShapedIds = listing.data
  .filter(
    (m) =>
      typeof m.max_input_tokens === "number" &&
      typeof m.max_output_tokens === "number" &&
      !(typeof m.mode === "string" && ["embedding", "rerank", "decisions"].includes(m.mode.toLowerCase())),
  )
  .map((m) => m.id)
  .sort();

describe("catalog invariants", () => {
  test("ids are unique", () => {
    assert.equal(CATALOG_BY_ID.size, CATALOG.length, "duplicate model id in catalog");
  });

  test("every curated id is chat-shaped in the recorded listing, with the measured window", () => {
    const byId = new Map(listing.data.map((m) => [m.id, m]));
    for (const entry of CATALOG) {
      const live = byId.get(entry.id);
      assert.ok(live, `${entry.id} not in fixture`);
      assert.equal(typeof live.max_input_tokens, "number", `${entry.id} has no measured max_input_tokens`);
      assert.equal(
        entry.contextWindow,
        live.max_input_tokens,
        `${entry.id} contextWindow must equal the listing max_input_tokens (== cap-oracle max_model_len)`,
      );
    }
  });

  test("the curated set is exactly the chat-shaped listing ids minus SEA-Guard", () => {
    const curated = CATALOG.map((e) => e.id).sort();
    const expected = chatShapedIds.filter((id) => !SKIP_MODEL_IDS.has(normalizeModelId(id)));
    assert.deepEqual(curated, expected);
  });

  test("windows and caps are positive and ordered", () => {
    for (const entry of CATALOG) {
      assert.ok(entry.contextWindow > 0, `${entry.id} contextWindow`);
      assert.ok(entry.maxTokens > 0, `${entry.id} maxTokens`);
      assert.ok(
        entry.maxTokens <= entry.contextWindow,
        `${entry.id} maxTokens ${entry.maxTokens} exceeds contextWindow ${entry.contextWindow}`,
      );
      assert.ok(entry.name.length > 0, `${entry.id} has no display name`);
      assert.ok(entry.input.includes("text"), `${entry.id} must accept text`);
    }
  });

  test("all entries are text-only (no SEA-LION id accepts image input — surf_images 404, 2026-11-26)", () => {
    for (const entry of CATALOG) {
      assert.deepEqual(entry.input, ["text"], `${entry.id} input`);
    }
  });

  test("prices are zero exactly for the unpriced entries, which carry a priceNote", () => {
    for (const entry of CATALOG) {
      const zero = entry.usd.input === 0 && entry.usd.output === 0 && entry.usd.cacheRead === 0 && entry.usd.cacheWrite === 0;
      assert.ok(zero, `${entry.id}: no published price — must be zero + priceNote, got ${JSON.stringify(entry.usd)}`);
      assert.ok(entry.priceNote, `${entry.id} is unpriced (0) but has no priceNote`);
      assert.match(entry.priceNote!, /unpriced, not free/i);
    }
  });

  test("only chat-template entries declare a thinking map; the map is complete and off is a real disable", () => {
    for (const entry of CATALOG) {
      if (entry.thinking.kind === "chat-template") {
        assert.deepEqual(entry.thinking.levels, SEA_LION_THINKING_LEVELS, `${entry.id} map`);
      }
    }
    // `off` must never be null/undefined: null would clamp UP and silently
    // bill reasoning the user turned off; undefined would leak the pi level
    // name onto the wire.
    assert.equal(typeof SEA_LION_THINKING_LEVELS.off, "string");
    for (const [level, value] of Object.entries(SEA_LION_THINKING_LEVELS)) {
      assert.equal(typeof value, "string", `level ${level} must map to a string, got ${value}`);
    }
  });

  test("reasoning families are exactly the supports_reasoning=true ids of /model/info", () => {
    // /model/info, 2026-11-26: supports_reasoning=true for the Qwen/Nemotron
    // ids (v4-32B-IT via its v5-27B backend); unset for Gemma-SEA-LION-v4-27B-IT.
    const reasoning = new Set([
      "aisingapore/Qwen-SEA-LION-v4-32B-IT",
      "aisingapore/Qwen-SEA-LION-v4.5-27B-IT",
      "aisingapore/Qwen-SEA-LION-v5-27B",
      "aisingapore/Qwen-SEA-LION-v5-397B-A17B-Plus-NVFP4",
      "aisingapore/Nemotron-SEA-LION-v4.8-120B-A12B",
    ]);
    for (const entry of CATALOG) {
      assert.equal(
        entry.thinking.kind === "chat-template",
        reasoning.has(entry.id),
        `${entry.id} thinking kind mismatch`,
      );
    }
  });
});

describe("known = registered ∪ excluded", () => {
  test("SEA-Guard is decided against (classifier, not chat)", () => {
    assert.ok(SKIP_MODEL_IDS.has(normalizeModelId("aisingapore/SEA-Guard")));
    assert.ok(isKnownId("aisingapore/SEA-Guard"));
    assert.ok(!CATALOG_BY_ID.has("aisingapore/SEA-Guard"));
  });

  test("embedding/rerank/decisions listing ids are all known", () => {
    for (const m of listing.data) {
      if (m.mode && NON_CHAT_MODES.has(m.mode.toLowerCase())) {
        assert.ok(isKnownListingEntry(m), `${m.id} (mode ${m.mode}) must be known/excluded`);
        assert.ok(!CATALOG_BY_ID.has(m.id), `${m.id} must not be registered`);
      }
    }
  });

  test("every fixture id that is not registered must be known, so discovery can never re-add it", () => {
    const curated = new Set(CATALOG_BY_ID.keys());
    for (const m of listing.data) {
      if (!curated.has(m.id)) assert.ok(isKnownListingEntry(m), `${m.id} must be known`);
    }
  });

  test("a genuinely new chat id is not known", () => {
    assert.equal(isKnownId("aisingapore/Qwen-SEA-LION-v6-72B"), false);
    assert.equal(isKnownListingEntry({ id: "BAAI/bge-m3", mode: "embedding" }), true, "embedding known via mode");
    assert.equal(isKnownId("BAAI/bge-m3"), false, "id alone does not match — the mode carries it");
    assert.ok(EXCLUDED_RE.test("aisingapore/SEA-LION-E5-Embedding-600M"));
  });
});
