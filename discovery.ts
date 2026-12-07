/**
 * Live model discovery — the dynamic half of a semi-dynamic catalog.
 *
 * `GET {base}/models` is authenticated on this LiteLLM proxy (no/invalid key
 * → 401 `auth_error`/`token_not_found_in_db`, measured 2026-11-26) and
 * returns `{"object":"list","data":[{id, object, created, owned_by, mode?,
 * max_input_tokens?, max_output_tokens?}]}`. Both research keys returned
 * byte-identical 13-id bodies, so no grant filtering is needed — the overlay
 * is purely additive.
 *
 * The overlay is **additive and unknowns-only**: known ids (registered ∪
 * deliberately excluded, alias-normalised via `isKnownId`) keep their curated
 * caps, and a failed or empty listing returns `[]` so the baseline survives.
 * A candidate becomes a model only when the listing itself marks it
 * chat-served: numeric `max_input_tokens` AND `max_output_tokens` (embedding
 * ids carry both too, so also require) `mode` not in NON_CHAT_MODES and not
 * matching EXCLUDED_RE / SKIP_MODEL_IDS. `mode` is absent for the chat ids
 * and "chat" for two of them, so absence means "not a known non-chat mode",
 * not "embedding".
 */

import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { isKnownId, isKnownListingEntry, normalizeModelId } from "./catalog.ts";
import { API_KEY_ENV_VAR, unknownModelToModel, type SeaLionModel } from "./models.ts";

/** `GET /v1/models` entry shape (only the fields we read). */
export interface ModelListingEntry {
  id?: unknown;
  mode?: unknown;
  max_input_tokens?: unknown;
  max_output_tokens?: unknown;
}

interface ModelsResponse {
  object?: string;
  data?: ModelListingEntry[];
}

/**
 * Pull overlay candidates out of a `/v1/models` body. Pure and testable.
 * Returns the full candidate records (id + measured caps), deduped,
 * alias-normalised for the known-check but original-case for the model id.
 */
export function parseListing(payload: unknown): ModelListingEntry[] {
  if (typeof payload !== "object" || payload === null) return [];
  const data = (payload as ModelsResponse).data;
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const out: ModelListingEntry[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const id = entry.id;
    if (typeof id !== "string") continue;
    const trimmed = id.trim();
    if (!trimmed) continue;
    // A chat-served language model per the listing itself: both caps numeric
    // and no non-chat mode. Embeddings/rerankers/decisions ids fail here or
    // in the known/excluded predicate.
    if (typeof entry.max_input_tokens !== "number" || typeof entry.max_output_tokens !== "number")
      continue;
    if (isKnownListingEntry({ id: trimmed, mode: entry.mode })) continue;
    const key = normalizeModelId(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** Backwards-compatible id-only view. */
export function parseModelIds(payload: unknown): string[] {
  return parseListing(payload)
    .map((entry) => (typeof entry.id === "string" ? entry.id.trim() : ""))
    .filter(Boolean);
}

/**
 * Overlay for discovered ids the catalog does not know. Known and excluded ids
 * are skipped so a plugin update to curated caps wins without waiting for a
 * refresh. Caps come from the listing (measured); cost stays zero (unpriced).
 */
export function buildOverlay(
  entries: readonly ModelListingEntry[],
  baseUrl: string,
): SeaLionModel[] {
  return entries
    .filter((entry) => typeof entry.id === "string" && !isKnownId(entry.id))
    .map((entry) => {
      const id = (entry.id as string).trim();
      return unknownModelToModel(
        id,
        baseUrl,
        typeof entry.max_input_tokens === "number" ? entry.max_input_tokens : undefined,
        // the listing's max_output_tokens equals its input cap and answers a
        // different question; keep the conservative estimate instead
      );
    });
}

/**
 * Resolve the key for the listing call. Prefers pi's effective credential;
 * falls back to `SEA_LION_API_KEY` so a refresh triggered before `/login`
 * still works. Both paths are trimmed.
 */
export function resolveDiscoveryKey(
  context: RefreshModelsContext,
  env: (name: string) => string | undefined = (name) => process.env[name],
): string | undefined {
  const credential = context.credential;
  if (credential?.type === "api_key" && typeof credential.key === "string") {
    const key = credential.key.trim();
    if (key) return key;
  }
  const fromEnv = env(API_KEY_ENV_VAR)?.trim();
  return fromEnv || undefined;
}

/**
 * `fetchModels` implementation. Never throws: returning `[]` leaves the curated
 * baseline (and any previously persisted overlay) untouched, so an offline
 * start degrades to "static catalog", never "broken provider".
 */
export async function fetchSeaLionModels(
  baseUrl: string,
  context: RefreshModelsContext,
  timeoutMs = 8_000,
): Promise<SeaLionModel[]> {
  if (!context.allowNetwork || context.signal.aborted) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  context.signal.addEventListener("abort", onAbort, { once: true });

  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/models`;
    const key = resolveDiscoveryKey(context);
    const headers: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) return [];
    const entries = parseListing(await response.json());
    return buildOverlay(entries, baseUrl);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener("abort", onAbort);
  }
}
