/**
 * Top-level barrel — re-exports everything in /schemas so callers can do:
 *
 *   import { uuid, profileFormSchema, subscribeRequestSchema } from "@/schemas";
 *
 * Prefer importing from the specific sub-module when you only need a few
 * symbols and want a tighter import surface.
 */

export * from "./primitives";
export * from "./env";
export * from "./plaid";
export * from "./domain/profile";
export * from "./domain/budget";
export * from "./domain/goal";
export * from "./domain/debt";
export * from "./domain/transaction";
export * from "./domain/account";
export * from "./domain/queue";
export * from "./domain/lifecycle";
export * from "./domain/subscription";
export * from "./domain/coach";
export * from "./api";
