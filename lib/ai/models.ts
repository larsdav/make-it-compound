/** Workers AI model IDs, centralized so a catalog swap is one edit.
 *  All run via env.AI.run(...) — in-network, no third-party key.
 *
 *  Scope: ONLY the five new/upgraded Claude-tier features. Pre-existing
 *  features (categorization, weekly insight, health narrative, …) keep
 *  their per-feature MODEL constants — do not migrate them here. */
export const AI_MODELS = {
  /** Coach session brief + Ask answer — strongest open reasoning, cheap output. */
  reasoning: "@cf/openai/gpt-oss-120b",
  /** Note summary + coach outreach — cheap, strong summarizer, huge context. */
  summarize: "@cf/google/gemma-4-26b-a4b-it",
  /** Ask classify — fast MoE, structured output. */
  classify: "@cf/qwen/qwen3-30b-a3b-fp8",
} as const;

export type AiModelRole = keyof typeof AI_MODELS;
