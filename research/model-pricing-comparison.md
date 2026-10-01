# Model pricing comparison research

Updated: 2026-10-01

## Findings

- LiteLLM's official model price registry stores independent `input_cost_per_token` and `output_cost_per_token` fields for token billing, separate cache/audio/reasoning costs where applicable, and `output_cost_per_image` for image generation. This establishes that a single universal model price is not an intrinsic model attribute; cost depends on the request's usage dimensions. Source: https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json
- The project's own collector applies its currently resolved group/user rate to token prices: `effectiveRate = (user_rate_multiplier if present else rate_multiplier) * peakMultiplier`, then input/output are scaled into USD per million tokens. For per-request/image billing it multiplies listed single-request price by `rate` (peak is not applied there). Source: `provider.go` (`parseItems`).
- NewAPI pricing parser derives token prices as `model_ratio * 2 * rate` and output as `model_ratio * 2 * completion_ratio * rate`; per-request pricing is `model_price * rate`. Source: `newapi.go` (`parseNewAPIItemsFromPricing`). The factor 2 and completion ratio are NewAPI schema semantics in this collector, not a general cross-provider pricing standard.
- The collector snapshot currently carries input, output, per-request prices and resolved multipliers. It does not carry cached-input price, reasoning-token price, per-image resolution tiers, or a standard workload profile.

## Consequences for a comparable price

There is no workload-independent scalar that faithfully ranks models with different input/output prices. For token models, a comparable request cost must be calculated from an explicit workload: `input_tokens * input_price / 1,000,000 + output_tokens * output_price / 1,000,000`, with cache/reasoning terms added only when that model's applicable prices are known. The channel/group/user/peak multiplier must be included exactly once in the effective prices.

Per-request models have a different unit. They should be ranked against other per-request models only, unless the UI declares a concrete task profile (for example, one image at a selected resolution) and never compares that result as if it were a token cost.

## Recommended product default

For a first comparable sort across token-priced records, use a clearly disclosed reference workload of 1,000,000 input tokens plus 1,000,000 output tokens. Its aggregate cost is `effective_input_price + effective_output_price` in the collector's displayed USD-per-million-token units. Also expose the separate input and output prices, keep request/image billing in its own sort category, and present category-specific cheapest options. If the intended usage mix differs, make input/output token counts configurable rather than claiming the scalar is universally cheapest.

Before implementation, confirm whether the default workload should be 1M input + 1M output, or a usage mix closer to the user's real traffic.
