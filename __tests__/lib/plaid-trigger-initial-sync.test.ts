/**
 * triggerInitialSync — workflow-by-default with queue fallback.
 */

import { triggerInitialSync } from "@/lib/plaid/trigger-initial-sync";

type Sent = Record<string, unknown>;
type Created = { id?: string; params: unknown };

function makeEnv(opts: { hasWorkflow?: boolean; workflowThrows?: boolean }) {
  const sent: Sent[] = [];
  const created: Created[] = [];
  const env = {
    PLAID_QUEUE: { send: async (m: Sent) => { sent.push(m); } },
    WORKFLOW_PLAID_ONBOARDING: opts.hasWorkflow
      ? { create: async (o: Created) => { if (opts.workflowThrows) throw new Error("boom"); created.push(o); } }
      : undefined,
  };
  return { env: env as unknown as Parameters<typeof triggerInitialSync>[0], sent, created };
}

describe("triggerInitialSync", () => {
  it("starts the workflow when the binding is present", async () => {
    const { env, sent, created } = makeEnv({ hasWorkflow: true });
    const route = await triggerInitialSync(env, "item_1", "user_1");
    expect(route).toBe("workflow");
    expect(sent).toHaveLength(0);
    expect(created).toHaveLength(1);
    expect(created[0]!.params).toEqual({ itemId: "item_1", userId: "user_1" });
  });

  it("falls back to the queue when the workflow binding is absent (e.g. prod not yet deployed)", async () => {
    const { env, sent, created } = makeEnv({ hasWorkflow: false });
    const route = await triggerInitialSync(env, "item_2", "user_2");
    expect(route).toBe("queue");
    expect(created).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "initial_link", itemId: "item_2", userId: "user_2" });
  });

  it("falls back to the queue when workflow create() throws", async () => {
    const { env, sent } = makeEnv({ hasWorkflow: true, workflowThrows: true });
    const route = await triggerInitialSync(env, "item_3", "user_3");
    expect(route).toBe("queue");
    expect(sent).toHaveLength(1);
  });
});
