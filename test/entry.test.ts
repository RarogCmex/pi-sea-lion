/**
 * Fake-pi entry test: import the real extension default export with a stubbed
 * `ExtensionAPI` and assert the wiring — provider registered, exactly the
 * `message_end` + `turn_end` hooks and NO `before_provider_request` (nothing
 * measured on 2026-11-26 requires a payload rewrite — the thinking toggle
 * lives in compat.chatTemplateKwargs — so a hook is a deliberate act, and
 * this test is the one that fails if someone adds one). The preload aliases
 * "@earendil-works/pi-ai" to the compat entrypoint so `index.ts` imports.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import seaLionExtension from "../index.ts";

type Handler = (event: any, context?: any) => any;

function fakePi(): { pi: ExtensionAPI; handlers: Map<string, Handler[]>; providers: any[] } {
  const handlers = new Map<string, Handler[]>();
  const providers: any[] = [];
  const pi = {
    on: (event: string, handler: Handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    registerProvider: (provider: any) => {
      providers.push(provider);
    },
    registerCommand: () => {},
  } as unknown as ExtensionAPI;
  return { pi, handlers, providers };
}

function run(handlers: Map<string, Handler[]>, event: string, payload: any, context?: any): any {
  const list = handlers.get(event) ?? [];
  let result: any;
  for (const handler of list) result = handler(payload, context);
  return result;
}

const AUTH_401 = '401: {"error":{"message":"Authentication Error, No api key passed in.","type":"auth_error","param":"None","code":"401"}}';
const ACCESS_403 = '403: {"error":{"message":"The requested model \'aisingapore/Llama-SEA-LION-v3.5-70B-R\' is not available for this API key, or the model name is invalid.","type":"key_model_access_denied","param":"model","code":"403"}}';
const OVERFLOW_DIALECT = '400: {"error":{"message":"Input validation: request exceeds the context capacity of 262144 tokens","type":"invalid_request_error","code":"400"}}';
const CAP_400 = '400: {"error":{"message":"litellm.BadRequestError: OpenAIException - max_tokens=99999999 cannot be greater than max_model_len=262144. Please request fewer output tokens. (parameter=max_tokens, value=99999999)","type":"BadRequestError","param":"max_tokens","code":"400"}}';

describe("extension wiring", () => {
  test("registers the sea-lion provider and exactly message_end + turn_end", () => {
    const { pi, handlers, providers } = fakePi();
    seaLionExtension(pi);
    assert.equal(providers.length, 1);
    assert.equal(providers[0].id, "sea-lion");
    assert.equal(providers[0].name, "SEA-LION (AI Singapore)");
    assert.deepEqual(
      [...handlers.keys()].sort(),
      ["message_end", "turn_end"],
      "no before_provider_request hook may be registered — no measured need (2026-11-26 probes)",
    );
  });

  test("message_end rewrites a missed overflow dialect so compaction can fire", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    const result = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: "sea-lion", errorMessage: OVERFLOW_DIALECT },
    });
    assert.match(result.message.errorMessage, /^context_length_exceeded: /);
  });

  test("message_end never rewrites the cap-oracle 400 (bad max_tokens parameter)", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    const result = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: "sea-lion", errorMessage: CAP_400 },
    });
    assert.equal(result, undefined, "cap oracle is not an overflow — no rewrite");
  });

  test("message_end clarifies a 401 auth failure and leaves other providers alone", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    const auth = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: "sea-lion", errorMessage: AUTH_401 },
    });
    assert.match(auth.message.errorMessage, /sea-lion\.ai\/try-sea-lion/);
    assert.match(auth.message.errorMessage, /SEA_LION_API_KEY/);
    assert.match(auth.message.errorMessage, /auth_error/, "vendor type kept");

    const other = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: "openai", errorMessage: AUTH_401 },
    });
    assert.equal(other, undefined);

    const ok = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "stop", provider: "sea-lion", errorMessage: AUTH_401 },
    });
    assert.equal(ok, undefined);
  });

  test("message_end clarifies a 403 model-access failure (unknown id vs not granted)", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    const result = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: "sea-lion", errorMessage: ACCESS_403 },
    });
    assert.match(result.message.errorMessage, /GET \/v1\/models/);
    assert.match(result.message.errorMessage, /key_model_access_denied/);
  });

  test("message_end order: model-access (403) is checked before auth (401-looking 403 stays access)", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    // a 403 whose body mentions 401 must still be classified as model access
    const weird = '403: {"error":{"type":"key_model_access_denied","message":"not available; see 401 docs"}}';
    const result = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: "sea-lion", errorMessage: weird },
    });
    assert.match(result.message.errorMessage, /not available for this API key/);
  });

  test("turn_end appends a deduped auth hint in the TUI only", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    const message = { role: "assistant", stopReason: "error", provider: "sea-lion", errorMessage: AUTH_401 };
    const result = run(handlers, "turn_end", { outcome: "error", message, entries: [] }, { hasUI: true });
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].customType, "sea-lion-auth-help");
    assert.match(result.entries[0].content, /try-sea-lion/);

    const deduped = run(
      handlers,
      "turn_end",
      { outcome: "error", message, entries: [{ customType: "sea-lion-auth-help" }] },
      { hasUI: true },
    );
    assert.equal(deduped, undefined);
  });

  test("turn_end appends a deduped model-access hint, distinct from the auth one", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    const message = { role: "assistant", stopReason: "error", provider: "sea-lion", errorMessage: ACCESS_403 };
    const result = run(handlers, "turn_end", { outcome: "error", message, entries: [] }, { hasUI: true });
    assert.equal(result.entries[0].customType, "sea-lion-model-access-help");
    assert.match(result.entries[0].content, /GET \/v1\/models/);
  });

  test("turn_end stays silent in print mode so `pi -p` still prints the error", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    const result = run(
      handlers,
      "turn_end",
      {
        outcome: "error",
        message: { role: "assistant", stopReason: "error", provider: "sea-lion", errorMessage: AUTH_401 },
        entries: [],
      },
      { hasUI: false },
    );
    assert.equal(result, undefined);
  });

  test("a successful turn produces no entry", () => {
    const { pi, handlers } = fakePi();
    seaLionExtension(pi);
    const result = run(
      handlers,
      "turn_end",
      { outcome: "stop", message: { role: "assistant", stopReason: "stop", provider: "sea-lion" }, entries: [] },
      { hasUI: true },
    );
    assert.equal(result, undefined);
  });
});
