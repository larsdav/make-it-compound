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

  it("keeps the instance id within the Workflows 100-char limit for realistic ids", async () => {
    // Supabase user ids are 36-char UUIDs; Plaid item_ids run ~37 chars. The
    // unshortened concatenation was ~102 chars and every create() failed with
    // `instance.invalid_id` (silently degrading to the queue path).
    const { env, created } = makeEnv({ hasWorkflow: true });
    const userId = "123e4567-e89b-12d3-a456-426614174000";
    const itemId = "wz666MBjYWTp2PDzzggYhM6oWWmBbhg9PpM6o";
    await triggerInitialSync(env, itemId, userId);
    expect(created).toHaveLength(1);
    const id = created[0]!.id!;
    expect(id.length).toBeLessThanOrEqual(100);
    expect(id).toContain(userId); // greppable-by-user property
    expect(created[0]!.params).toEqual({ itemId, userId }); // full item_id still in params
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
