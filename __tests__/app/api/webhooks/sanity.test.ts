/**
 * Tests for POST /api/webhooks/sanity — shared-secret auth, on-demand ISR
 * revalidation of the Sanity-rendered surfaces, and the Studio-type →
 * Vectorize ContentType mapping (`post` → "blog_post"; before 2026-07-14 the
 * route only accepted the non-existent blog_post/resource/course names, so
 * real posts were never indexed).
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const indexSanityContent  = jest.fn().mockResolvedValue(undefined);
const deleteSanityContent = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/ai/embeddings", () => ({
  indexSanityContent:  (...a: unknown[]) => indexSanityContent(...a),
  deleteSanityContent: (...a: unknown[]) => deleteSanityContent(...a),
}));

const revalidatePath = jest.fn();
jest.mock("next/cache", () => ({
  revalidatePath: (...a: unknown[]) => revalidatePath(...a),
}));

import { POST } from "@/app/api/webhooks/sanity/route";

const SECRET = "test-sanity-webhook-secret-123456";

function makeReq(payload: unknown, secret: string | null = SECRET): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (secret !== null) headers.set("x-sanity-webhook-secret", secret);
  return new NextRequest("https://makeitcompound.com/api/webhooks/sanity", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

const postPayload = {
  _type: "post",
  _id: "doc-1",
  operation: "update" as const,
  result: {
    _id: "doc-1",
    _type: "post",
    title: "Compound Interest 101",
    slug: { current: "compound-interest-101" },
    body: [{ _type: "block", children: [{ text: "hello" }] }],
    tags: ["saving"],
  },
};

describe("POST /api/webhooks/sanity", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.SANITY_WEBHOOK_SECRET = SECRET;
  });
  afterAll(() => {
    delete process.env.SANITY_WEBHOOK_SECRET;
  });

  it("404s without the shared-secret header", async () => {
    const res = await POST(makeReq(postPayload, null));
    expect(res.status).toBe(404);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("404s on a wrong secret and when the env secret is unset", async () => {
    expect((await POST(makeReq(postPayload, "wrong"))).status).toBe(404);
    delete process.env.SANITY_WEBHOOK_SECRET;
    expect((await POST(makeReq(postPayload))).status).toBe(404);
  });

  it("revalidates all Sanity surfaces + the detail page and indexes a `post` as blog_post", async () => {
    const res = await POST(makeReq(postPayload));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { action?: string; revalidated: string[] };

    expect(json.revalidated).toEqual([
      "/blog", "/thank-you", "/sitemap.xml", "/feed.xml", "/blog/compound-interest-101",
    ]);
    for (const p of json.revalidated) expect(revalidatePath).toHaveBeenCalledWith(p);

    // The Studio type is `post` — must map to the Vectorize name, not be dropped.
    expect(json.action).toBe("indexed");
    expect(indexSanityContent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "blog_post", slug: "compound-interest-101" }),
      env,
    );
  });

  it("revalidates listings (not a detail path) and deletes from Vectorize on delete", async () => {
    const res = await POST(makeReq({ _id: "doc-1", _type: "post", operation: "delete" }));
    const json = (await res.json()) as { action?: string; revalidated: string[] };

    expect(json.action).toBe("deleted");
    expect(json.revalidated).toEqual(["/blog", "/thank-you", "/sitemap.xml", "/feed.xml"]);
    expect(deleteSanityContent).toHaveBeenCalledWith(["doc-1"], env);
  });

  it("never builds a detail path from an unsafe slug", async () => {
    const payload = {
      ...postPayload,
      result: { ...postPayload.result, slug: { current: "../../etc/passwd" } },
    };
    const res = await POST(makeReq(payload));
    const json = (await res.json()) as { revalidated: string[] };

    expect(json.revalidated).toEqual(["/blog", "/thank-you", "/sitemap.xml", "/feed.xml"]);
    expect(revalidatePath).not.toHaveBeenCalledWith(expect.stringContaining(".."));
  });

  it("tolerates GROQ nulls for missing projected fields (the 2026-07-14 backfill bug)", async () => {
    // A GROQ projection emits `"field": null` for attributes the document
    // doesn't have — postType has no `tags`, so REAL deliveries carry
    // tags: null. This must parse (index with empty tags), never invalid_body.
    const payload = {
      _type: "post",
      _id: "doc-2",
      operation: "update" as const,
      result: {
        _id: "doc-2", _type: "post", title: "T",
        slug: { current: "t" }, body: null, tags: null,
        isPremium: null, tier: null,
      },
    };
    const res = await POST(makeReq(payload));
    const json = (await res.json()) as { action?: string; ignored?: string };

    expect(json.ignored).toBeUndefined();
    expect(json.action).toBe("indexed");
    expect(indexSanityContent).toHaveBeenCalledWith(
      expect.objectContaining({ tags: [], body: "", tier: "free" }),
      env,
    );
  });

  it("acks unknown content types with revalidation but no indexing", async () => {
    const payload = { ...postPayload, result: { ...postPayload.result, _type: "author" } };
    const res = await POST(makeReq(payload));
    const json = (await res.json()) as { action?: string; revalidated: string[] };

    expect(json.action).toBeUndefined();
    expect(json.revalidated).toContain("/blog");
    expect(indexSanityContent).not.toHaveBeenCalled();
  });
});
