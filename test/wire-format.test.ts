/**
 * Wire-format tests — drive pi's REAL `openai-completions` adapter (the same
 * `openAICompletionsApi()` `index.ts` registers) with a stub `fetch` and an
 * `onPayload` capture, and assert the exact outgoing bytes across the whole
 * catalog × every thinking level. Nothing touches the network.
 *
 * This is the test that catches a compat-flag lie: every flag in
 * models.ts CHAT_COMPAT exists to change these bytes. It also pins the
 * asserted ABSENCE of a `before_provider_request` hook at the wire seam:
 * no measured probe (2026-11-26) requires a payload rewrite — the thinking
 * toggle is compat-native — so the payload must pass through as pi built it.
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type {
  AssistantMessage,
  Context,
  Model,
  ThinkingLevel,
  Tool,
  ToolResultMessage,
  TranscriptContext,
  Usage,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
// pi 1.5.0+: pi-ai no longer re-exports TypeBox; the builder comes from the
// host's bundled `typebox` (linked by scripts/link-pi.mjs).
import { Type } from "typebox";
import { CATALOG, CATALOG_BY_ID } from "../catalog.ts";
import { DEFAULT_BASE_URL, PROVIDER_ID, entryToModel } from "../models.ts";

const api = openAICompletionsApi();

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const weatherTool: Tool = {
  name: "get_weather",
  description: "Look up the weather for a city.",
  parameters: Type.Object({ city: Type.String({ description: "City name" }) }),
};

function model(id: string): Model<"openai-completions"> {
  const entry = CATALOG_BY_ID.get(id);
  assert.ok(entry, `${id} missing from catalog`);
  return entryToModel(entry, DEFAULT_BASE_URL) as Model<"openai-completions">;
}

function context(overrides: Partial<Context> = {}): TranscriptContext {
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent.",
    messages: [{ role: "user", content: "Say hi.", timestamp: Date.now() }],
    ...overrides,
  });
}

let requestedUrl: string | undefined;

afterEach(() => {
  requestedUrl = undefined;
});

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function toolTranscript(toolResultText: string, tools: Tool[]): TranscriptContext {
  const assistant: AssistantMessage = {
    role: "assistant",
    content: [
      { type: "toolCall", id: "call_1", name: "get_weather", arguments: { city: "Paris" } },
    ],
    api: "openai-completions",
    provider: PROVIDER_ID,
    model: "aisingapore/Qwen-SEA-LION-v5-27B",
    usage: ZERO_USAGE,
    stopReason: "toolUse",
    timestamp: Date.now(),
  };
  const toolResult: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "call_1",
    toolName: "get_weather",
    content: [{ type: "text", text: toolResultText }],
    isError: false,
    timestamp: Date.now(),
  };
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent.",
    tools,
    messages: [
      { role: "user", content: "Weather in Paris?", timestamp: Date.now() },
      assistant,
      toolResult,
      { role: "user", content: "Continue.", timestamp: Date.now() },
    ],
  });
}

/**
 * Run a stream to its (expected) failure and return the JSON-round-tripped
 * body pi would have sent. The round-trip is deliberate: pi assigns several
 * fields the literal value `undefined`, so a `key in body` check would lie
 * about the wire bytes.
 */
async function capture(
  target: Model<"openai-completions">,
  options: {
    reasoning?: ThinkingLevel;
    maxTokens?: number;
    tools?: Tool[];
    transcript?: TranscriptContext;
  } = {},
): Promise<Record<string, any>> {
  let payload: Record<string, any> | undefined;
  const transcript = options.transcript ?? context({ tools: options.tools });
  const stream = api.streamSimple(target, transcript, {
    apiKey: "sk_test",
    reasoning: options.reasoning,
    maxTokens: options.maxTokens ?? 2048,
    onPayload: (body) => {
      payload = body as Record<string, any>;
    },
    fetch: ((url: any) => {
      requestedUrl = String(url);
      throw new Error("network blocked by test");
    }) as unknown as typeof fetch,
  });

  for await (const event of stream) {
    if (event.type === "error" || event.type === "done") break;
  }

  assert.ok(payload, "adapter never built a request payload");
  return JSON.parse(JSON.stringify(payload));
}

describe("request shape common to every SEA-LION model", () => {
  test("posts to the /v1 chat completions endpoint", async () => {
    await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"));
    assert.equal(requestedUrl, "https://api.sea-lion.ai/v1/chat/completions");
  });

  test("uses max_tokens, not max_completion_tokens (both enforced by the cap oracle, chat honoured max_tokens=1 exactly)", async () => {
    const body = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"), { maxTokens: 4096 });
    assert.equal(body.max_tokens, 4096);
    assert.equal("max_completion_tokens" in body, false);
  });

  test("never sends fields the gateway does not document or honour", async () => {
    const body = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"), { tools: [weatherTool] });
    for (const field of [
      "store",
      "prompt_cache_retention",
      "prompt_cache_key",
      "priority",
      "n",
      "presence_penalty",
      "frequency_penalty",
      "reasoning_effort",
      "thinking",
    ]) {
      assert.equal(field in body, false, `${field} should not be sent`);
    }
  });

  test("asks for streaming usage so token accounting works", async () => {
    const body = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"));
    assert.equal(body.stream, true);
    assert.deepEqual(body.stream_options, { include_usage: true });
  });

  test("uses the system role, never developer", async () => {
    const body = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"));
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages[0].content, "You are pi, a coding agent.");
    assert.equal(body.messages.some((m: any) => m.role === "developer"), false);
  });

  test("sends plain function tools without the strict flag", async () => {
    const body = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"), { tools: [weatherTool] });
    assert.equal(body.tools.length, 1);
    const fn = body.tools[0].function;
    assert.equal(fn.name, "get_weather");
    assert.deepEqual(fn.parameters.properties.city, { type: "string", description: "City name" });
    assert.equal("strict" in fn, false);
  });

  test("tool results keep their wiring and real output byte for byte", async () => {
    const text = "Paris: 12°C, rain\n";
    const body = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"), { transcript: toolTranscript(text, [weatherTool]) });
    const tool = body.messages.find((m: any) => m.role === "tool");
    assert.ok(tool, "adapter sent no tool message");
    assert.equal(tool.tool_call_id, "call_1");
    assert.equal(tool.content, text);
  });
});

describe("enable_thinking: the measured vendor toggle across the whole catalog", () => {
  test("off sends chat_template_kwargs.enable_thinking:false (never top-level, never a level name)", async () => {
    // pi 1.1.0+: the "off" literal is converted to undefined inside the adapter
    // (P50), so cast past the type — the wire assertion below is what matters.
    const body = await capture(model("aisingapore/Qwen-SEA-LION-v4.5-27B-IT"), { reasoning: "off" as ThinkingLevel });
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    assert.equal("enable_thinking" in body, false, "the toggle is nested, not top-level");
  });

  test("every non-off level sends enable_thinking:true (server default is ON)", async () => {
    for (const level of LEVELS.slice(1)) {
      const body = await capture(model("aisingapore/Qwen-SEA-LION-v4.5-27B-IT"), { reasoning: level as ThinkingLevel });
      assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true }, `${level} should turn thinking on`);
    }
  });

  test("catalog-wide matrix: every reasoning model × every level yields exactly the boolean toggle", async () => {
    for (const entry of CATALOG) {
      if (entry.thinking.kind !== "chat-template") continue;
      for (const level of LEVELS) {
        const body = await capture(model(entry.id), { reasoning: level as ThinkingLevel });
        assert.deepEqual(
          body.chat_template_kwargs,
          { enable_thinking: level !== "off" },
          `${entry.id} at ${level}`,
        );
        assert.equal("reasoning_effort" in body, false, "reasoning_effort was a measured no-op — never send it");
        assert.equal(body.stream, true);
      }
    }
  });

  test("no pi-internal level name ever leaks to the wire", async () => {
    for (const level of LEVELS) {
      const body = await capture(model("aisingapore/Qwen-SEA-LION-v4.5-27B-IT"), { reasoning: level as ThinkingLevel });
      const wire = JSON.stringify(body);
      for (const internal of ["minimal", "medium", "xhigh", "reasoningEffort", "thinkingLevelMap"]) {
        assert.equal(wire.includes(`"${internal}"`), false, `${level} leaked ${internal}`);
      }
    }
  });

  test("non-reasoning models (Gemma) send no thinking field at all", async () => {
    for (const level of ["off", "high", "max"] as ThinkingLevel[]) {
      const body = await capture(model("aisingapore/Gemma-SEA-LION-v4-27B-IT"), { reasoning: level });
      assert.equal("chat_template_kwargs" in body, false, `Gemma at ${level} must not send the kwarg`);
      assert.equal("reasoning_effort" in body, false);
      assert.equal("thinking" in body, false);
    }
  });

  test("thinking levels do not change anything else in the body", async () => {
    const base = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"), { reasoning: "low" as ThinkingLevel });
    for (const level of ["off", "high", "max"] as ThinkingLevel[]) {
      const other = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"), { reasoning: level });
      const a = { ...base, chat_template_kwargs: undefined };
      const b = { ...other, chat_template_kwargs: undefined };
      assert.deepEqual(b, a, `only chat_template_kwargs may differ between levels (${level})`);
    }
  });
});

describe("asserted absence: no payload hook rewrites pi's shapes", () => {
  test("a text-only parts array user turn goes out as pi built it", async () => {
    const body = await capture(model("aisingapore/Qwen-SEA-LION-v5-27B"), {
      transcript: normalizeContext({
        systemPrompt: "You are pi, a coding agent.",
        messages: [{ role: "user", content: [{ type: "text", text: "Say hi." }] as any, timestamp: Date.now() }],
      }),
    });
    const user = body.messages.find((m: any) => m.role === "user");
    assert.deepEqual(user.content, [{ type: "text", text: "Say hi." }]);
  });
});
