/**
 * What one provider integration can actually do, as served by
 * `GET /api/providers/capabilities`.
 *
 * The frontend renders its affordances from this shape and must never decide a
 * capability by comparing provider ids: a quota card once compared a display
 * label against a provider id and silently disabled itself for good.
 *
 * Defined once for both sides. `ProviderCapabilities` previously existed in
 * `provider-capabilities.service.ts` and `useProviderCapabilities.ts` with the
 * two lists already disagreeing, and `McpScope` / `McpTransport` existed three
 * times over.
 */
export {};
//# sourceMappingURL=capabilities.js.map