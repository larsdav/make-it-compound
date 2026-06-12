/**
 * Budget-method routing + display constants (Gap 3). The method VOCABULARY
 * comes from the wire (`BudgetMethodWire`); display copy comes from the
 * server responses (BUDGET_METHOD_INFO server-side) — this file only maps
 * methods onto mobile routes and shared method-agnostic labels, so no screen
 * hardcodes a method string in its logic.
 */

import type { Href } from "expo-router";
import type { BudgetMethodWire } from "@compound/shared";

/** Each method's onboarding/setup flow route (mirror of the web
 *  METHOD_ONBOARDING_PATH map). */
export const METHOD_FLOW_ROUTE: Record<BudgetMethodWire, Href> = {
  plan_ahead:          "/onboarding/three-buckets",
  zero_based:          "/onboarding/zero-based",
  fifty_thirty_twenty: "/onboarding/fifty-thirty-twenty",
  custom:              "/onboarding/custom",
  pay_yourself_first:  "/onboarding/pay-yourself-first",
  envelope:            "/onboarding/envelope",
};

/** Methodology-neutral display names (mirror of BUDGET_METHOD_INFO server-
 *  side) for surfaces that only have the enum (coach roster rollups).
 *  Client-facing copy never uses trademarked method names. */
export const METHOD_LABEL: Record<BudgetMethodWire, string> = {
  plan_ahead:          "Three Buckets",
  zero_based:          "Zero-based",
  fifty_thirty_twenty: "50/30/20",
  custom:              "Custom",
  pay_yourself_first:  "Pay Yourself First",
  envelope:            "Envelopes",
};

/** Locked-card explanation copy (stable `unavailableReason` slugs — same
 *  strings the web picker + settings changer render). */
export const METHOD_UNAVAILABLE_COPY: Record<"requires_coach" | "no_coach_template", string> = {
  requires_coach:    "Requires a coach — connect with one to unlock this method",
  no_coach_template: "Your coach hasn't set up a custom template yet — ask them to create one",
};
