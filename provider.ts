/**
 * Provider assembly.
 *
 * Split out from `index.ts` so it loads under plain Node (and `node --test`):
 * everything here resolves through pi-ai's core entrypoint. The one symbol
 * that does not — `openAICompletionsApi`, which pi's loader serves from the
 * compat entrypoint — is injected by `index.ts` instead of imported here.
 */

import {
  createProvider,
  envApiKeyAuth,
  type ApiKeyAuth,
  type Provider,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import { fetchSeaLionModels } from "./discovery.ts";
import {
  API_KEY_ENV_VAR,
  BASE_URL_ENV_VAR,
  DEFAULT_BASE_URL,
  DOCS_URL,
  PROVIDER_ID,
  TRY_URL,
  buildModels,
  resolveBaseUrl,
  type GatewayApi,
} from "./models.ts";

export { DOCS_URL, TRY_URL };
export const API_KEY_AUTH_NAME = "SEA-LION Trial API key";

type EnvReader = (name: string) => string | undefined;

const processEnv: EnvReader = (name) =>
  typeof process !== "undefined" ? process.env?.[name] : undefined;

/** Endpoint override for a proxy or a mirror. */
export function resolveSeaLionBaseUrl(env: EnvReader = processEnv): string {
  return resolveBaseUrl(env);
}

/**
 * Zero-inference key validation for `/login`: `GET {base}/models` with the
 * entered key. Measured 2026-11-26: 200 = key valid; 401 `auth_error` = no
 * key passed, 401 `token_not_found_in_db` = invalid/revoked key. Rejections
 * are not billed. (The proxy checks model access only after auth, so a 403
 * on a chat call means "id not granted", not "bad key".)
 *
 * `fetchImpl` is injectable so the offline suite can stub it; production uses
 * the global fetch. A network-level failure (offline login) is NOT a
 * rejection: the key is saved with a warning and the first real request
 * confirms it.
 */
export async function validateKeyZeroInference(
  key: string,
  baseUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  timeoutMs = 8_000,
): Promise<{ ok: true } | { ok: false; status: number; body: string } | { ok: "unverifiable"; reason: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/models`;
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${key}` },
      signal: controller.signal,
    });
    if (response.ok) return { ok: true };
    const body = await response.text().catch(() => "");
    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: response.status, body };
    }
    return { ok: "unverifiable", reason: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: "unverifiable", reason: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Standard stored-key-then-env resolution with SEA-LION touches: the
 * Playground/docs links during `/login`, whitespace trimming on both paths
 * (a pasted trailing newline answers the same opaque 401 as a revoked key),
 * and a zero-inference validation that rejects a bad key before saving.
 */
export function seaLionApiKeyAuth(): ApiKeyAuth {
  const base = envApiKeyAuth(API_KEY_AUTH_NAME, [API_KEY_ENV_VAR]);
  return {
    ...base,

    async login(interaction) {
      interaction.signal.throwIfAborted();
      interaction.notify({
        type: "info",
        message:
          "Create a SEA-LION Trial API key in the Playground (Google sign-in, one key per " +
          "user, shown once). The Trial key is free for POC at 10 requests/min per user:",
        links: [
          { url: TRY_URL, label: "SEA-LION Playground / Try SEA-LION" },
          { url: DOCS_URL, label: "SEA-LION API docs" },
        ],
      });
      const entered = await interaction.prompt({
        type: "secret",
        message: API_KEY_AUTH_NAME,
        placeholder: "sk-...",
      });
      interaction.signal.throwIfAborted();
      const key = entered.trim();
      if (!key) throw new Error("No API key entered.");
      const baseUrl = resolveBaseUrl();
      const verdict = await validateKeyZeroInference(key, baseUrl);
      if (verdict.ok === false) {
        throw new Error(
          `SEA-LION rejected the key (HTTP ${verdict.status}, GET /v1/models): invalid or ` +
            "revoked Trial key. Create/verify it in the Playground " +
            `(${TRY_URL}) and check ${BASE_URL_ENV_VAR} if you use a proxy. ` +
            `Body: ${verdict.body.slice(0, 300)}`,
        );
      }
      if (verdict.ok === "unverifiable") {
        interaction.notify({
          type: "info",
          message: `Could not reach SEA-LION to verify the key (${verdict.reason}); saving it — the first request will confirm.`,
        });
      }
      return { type: "api_key", key };
    },

    async resolve(input) {
      const resolved = await base.resolve(input);
      const key = resolved?.auth.apiKey?.trim();
      if (!resolved || !key) return undefined;
      return { ...resolved, auth: { ...resolved.auth, apiKey: key } };
    },
  };
}

/**
 * Build the `sea-lion` provider.
 *
 * `models` is the curated baseline (6 chat models measured on 2026-11-26),
 * always present and never network-dependent. `fetchModels` layers live
 * discovery on top: pi merges the overlay per id, persists it through its own
 * ModelsStore and restores it offline, so a new upstream id shows up without
 * a catalog edit while a failed listing degrades to the baseline.
 *
 * Only the `openai-completions` surface is registered: chat answered 200 on
 * every probed chat id and is the only surface that honoured the requested
 * max_tokens exactly (measured priority deviation from the Responses-first
 * house rule — /v1/responses and /v1/messages returned output_tokens=16 for
 * a max_tokens=1 request). See README "three states".
 */
export function buildSeaLionProvider(
  api: ProviderStreams,
  baseUrl: string = resolveSeaLionBaseUrl(),
): Provider<GatewayApi> {
  return createProvider<GatewayApi>({
    id: PROVIDER_ID,
    name: "SEA-LION (AI Singapore)",
    baseUrl,
    auth: { apiKey: seaLionApiKeyAuth() },
    models: buildModels(baseUrl),
    fetchModels: (context) => fetchSeaLionModels(baseUrl, context),
    api: { "openai-completions": api },
  });
}

export { BASE_URL_ENV_VAR, DEFAULT_BASE_URL };
