/**
 * Offline-suite guard and loader alias.
 *
 * Loaded as a preload (`node --test --import ./test/no-network.ts`) so the whole
 * `node --test` run:
 *
 *  1. has `globalThis.fetch` replaced with a throwing stub — a test that
 *     accidentally dials the real SEA-LION gateway fails loudly instead of
 *     spending the user's 10 req/min trial quota, making "offline tests" a
 *     property of the suite rather than a claim about it;
 *  2. resolves the bare "@earendil-works/pi-ai" specifier to pi-ai's `compat`
 *     entrypoint, exactly as pi's extension loader does. Plain Node resolves it
 *     to `dist/index`, which does not export `openAICompletionsApi`, so without
 *     this mirror `index.ts` (the one pi-runtime-coupled file) could not be
 *     imported by the entry test.
 */

import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@earendil-works/pi-ai") {
      return next("@earendil-works/pi-ai/compat", context);
    }
    return next(specifier, context);
  },
});

const blocked = (input: unknown): never => {
  const url = typeof input === "string" ? input : ((input as { url?: string })?.url ?? String(input));
  throw new Error(
    `offline suite dialed out: ${url} — stub fetch in the test (Layer 2) ` +
      `or move the check to live/check.ts`,
  );
};

globalThis.fetch = blocked as unknown as typeof fetch;
