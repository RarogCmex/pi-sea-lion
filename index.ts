/**
 * SEA-LION (AI Singapore) provider for pi.
 *
 * Registers `sea-lion` as a first-class pi-ai provider: the curated 6-model
 * chat catalog (measured on the live LiteLLM gateway 2026-11-26), bearer
 * Trial-key auth with a zero-inference `GET /v1/models` validation in
 * `/login`, the vendor chat-template thinking toggle
 * (`chat_template_kwargs.enable_thinking`), a live listing overlay, and a
 * narrow error layer (overflow marker when pi would miss the dialect, 401
 * auth, 403 model-access). pi ships no built-in `sea-lion`
 * (KnownProvider, pi-ai 1.6.1), so there is no id collision.
 *
 * There is deliberately NO `before_provider_request` hook: nothing measured
 * on 2026-11-26 requires a payload rewrite (the thinking toggle lives in
 * `compat.chatTemplateKwargs`, and pi's message shapes were pinned on the
 * wire offline in test/wire-format.test.ts — live payload probing of pi's
 * full shapes against the gateway is listed under "not verified" in the
 * README, this build spent $0). The absence is asserted in
 * test/entry.test.ts, so adding a hook later is a deliberate act.
 */

// NOTE on this import: pi's extension loader aliases the bare
// "@earendil-works/pi-ai" specifier to pi-ai's compat entrypoint, a strict
// superset of the core one that re-exports `openAICompletionsApi`. Subpaths
// other than /compat, /oauth and /providers/all are NOT aliased. tsconfig.json
// mirrors the loader's alias so `npm run typecheck` sees what pi sees. This is
// the only pi-runtime-only import in the package; everything else lives in
// modules plain Node can load, which is what makes them testable.
import { openAICompletionsApi } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  clarifyAuthError,
  clarifyModelAccessError,
  normalizeOverflowError,
  shouldClarifyAuth,
  shouldClarifyModelAccess,
} from "./errors.ts";
import { API_KEY_ENV_VAR, DOCS_URL, PROVIDER_ID, TRY_URL } from "./models.ts";
import { buildSeaLionProvider } from "./provider.ts";

export default function (pi: ExtensionAPI) {
  // Transient rewrite of the error bubble, guarded to this provider and to
  // error-stop assistant messages. Order matters: overflow first (so an
  // overflow that also looks auth-ish still triggers compaction), then the
  // more specific 403 model-access claim, then auth.
  pi.on("message_end", (event) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    if (message.stopReason !== "error") return;
    if (message.provider !== PROVIDER_ID) return;

    const overflow = normalizeOverflowError(message.errorMessage ?? "");
    if (overflow) return { message: { ...message, errorMessage: overflow } };

    if (shouldClarifyModelAccess(message)) {
      const access = clarifyModelAccessError(message.errorMessage ?? "");
      if (access) return { message: { ...message, errorMessage: access } };
    }

    if (!shouldClarifyAuth(message)) return;
    const auth = clarifyAuthError(message.errorMessage ?? "");
    if (!auth) return;
    return { message: { ...message, errorMessage: auth } };
  });

  // Persistent helper entry in the TUI only, deduped via customType so
  // re-emits do not stack. The `ctx.hasUI` gate is load-bearing: an entry
  // appended after the errored assistant message makes `pi -p` print nothing
  // at all, so print mode keeps only the rewritten error bubble.
  pi.on("turn_end", (event, ctx) => {
    if (!ctx.hasUI) return;
    if (event.outcome !== "error") return;
    const msg = event.message as unknown as {
      role: string;
      stopReason?: string;
      provider?: string;
      errorMessage?: string;
    };
    const access = shouldClarifyModelAccess(msg);
    if (!access && !shouldClarifyAuth(msg)) return;
    const customType = access ? "sea-lion-model-access-help" : "sea-lion-auth-help";
    if (event.entries.some((e) => (e as { customType?: string }).customType === customType))
      return;
    const content = access
      ? `SEA-LION: the requested model is not available for this API key (HTTP 403). ` +
        "The proxy conflates “unknown id” with “not granted” — compare the id against the " +
        "live `GET /v1/models` listing (both research keys returned the same 13 ids, " +
        `2026-11-26) or this plugin's catalog. Pick a listed model, e.g. ` +
        "`sea-lion/aisingapore/Qwen-SEA-LION-v5-27B`."
      : `SEA-LION: authentication failed (HTTP 401). Create/verify the Trial API key in the ` +
        `SEA-LION Playground (${TRY_URL}; free POC at 10 req/min, see ${DOCS_URL}), then run ` +
        `\`/login ${PROVIDER_ID}\` or set ${API_KEY_ENV_VAR}.`;
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message",
          customType,
          content,
          display: true,
        },
      ],
    };
  });

  pi.registerProvider(buildSeaLionProvider(openAICompletionsApi()));
}
