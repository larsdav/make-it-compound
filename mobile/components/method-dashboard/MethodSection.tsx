import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import type { BudgetMethodWire } from "@compound/shared";
import { useBudgetMethod } from "../../hooks/useBudgetMethod";
import { METHOD_FLOW_ROUTE } from "../../constants/budgetMethods";
import { Button, Card, SkeletonRow } from "../ui";
import { ZeroBasedSection } from "./ZeroBasedSection";
import { FiftyThirtyTwentySection } from "./FiftyThirtyTwentySection";
import { CustomSection } from "./CustomSection";
import { PayYourselfFirstSection } from "./PayYourselfFirstSection";
import { EnvelopeSection } from "./EnvelopeSection";
import { PlanAheadBucketBand } from "./PlanAheadBucketBand";

/** Mid-method-change "Setup in progress" card (Sprint 5) — an active setup
 *  row exists but isn't complete; never a blank method section. */
function SetupInProgressCard({
  method,
  methodName,
}: {
  method: BudgetMethodWire;
  methodName: string | null;
}) {
  const router = useRouter();
  return (
    <View className="mt-5 px-4">
      <Card>
        <Text className="font-sans text-base font-semibold text-foreground">
          Your budget setup is in progress
        </Text>
        <Text className="mt-1 font-sans text-sm text-muted-foreground">
          {methodName
            ? `Pick up where you left off setting up your ${methodName} budget.`
            : "Pick up where you left off setting up your budget."}
        </Text>
        <View className="mt-3 self-start">
          <Button size="sm" onPress={() => router.push(METHOD_FLOW_ROUTE[method])}>
            Continue setup
          </Button>
        </View>
      </Card>
    </View>
  );
}

/** No-method fallback card — shown when the welcome-back redirect was
 *  dismissed without picking (the redirect itself fires once per launch). */
function ChooseMethodCard() {
  const router = useRouter();
  return (
    <View className="mt-5 px-4">
      <Card>
        <Text className="font-sans text-base font-semibold text-foreground">
          Choose your budget method
        </Text>
        <Text className="mt-1 font-sans text-sm text-muted-foreground">
          Pick how you want Compound to organize your money — it takes about 2 minutes.
        </Text>
        <View className="mt-3 self-start">
          <Button size="sm" onPress={() => router.push("/onboarding/welcome-back")}>
            Pick my method
          </Button>
        </View>
      </Card>
    </View>
  );
}

/**
 * The dashboard's method-aware budget area — routes on useBudgetMethod()
 * exactly like the web /app page: zero-based / 50/30/20 / custom / PYF /
 * envelope get their self-fetching method section; plan_ahead gets the
 * three-bucket plan band (its day-to-day surface IS the standard envelope
 * view, so the Top-categories block stays alongside it — web-dashboard
 * parity). No method → choose-method card; incomplete setup →
 * setup-in-progress card. Household partners see the owner's resolved
 * method (server-side Gap 2) — same branches apply.
 */
export function MethodSection() {
  const bm = useBudgetMethod();

  if (bm.isLoading) {
    return (
      <View className="mt-5 px-4">
        <Card>{[0, 1].map((i) => <SkeletonRow key={i} />)}</Card>
      </View>
    );
  }
  // Boot-style failures are handled by the queries inside each section; a
  // failed method read just falls back to the standard dashboard.
  if (bm.isError) return null;

  if (bm.method === null) {
    // Partners without a resolvable owner method see the standard dashboard.
    return bm.isSharedBudget ? null : <ChooseMethodCard />;
  }
  if (!bm.isSetupComplete) {
    // Partner view never runs setup — the owner does (server enforces
    // owner_only); show nothing rather than a dead "Continue setup" button.
    return bm.isSharedBudget ? null : (
      <SetupInProgressCard method={bm.method} methodName={bm.methodName} />
    );
  }

  switch (bm.method) {
    case "zero_based":
      return <ZeroBasedSection />;
    case "fifty_thirty_twenty":
      return <FiftyThirtyTwentySection />;
    case "custom":
      return <CustomSection />;
    case "pay_yourself_first":
      return <PayYourselfFirstSection />;
    case "envelope":
      return <EnvelopeSection />;
    case "plan_ahead":
      return bm.planAhead ? (
        <View className="mt-5 px-4">
          <PlanAheadBucketBand
            fixedTotalCents={bm.planAhead.fixedTotalCents}
            daytodayBudgetCents={bm.planAhead.daytodayBudgetCents}
            sinkingTotalCents={bm.planAhead.sinkingTotalCents}
            monthlyIncomeCents={bm.monthlyIncomeCents}
          />
        </View>
      ) : null;
  }
}
