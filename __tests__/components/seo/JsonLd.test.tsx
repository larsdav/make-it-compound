/**
 * JsonLd injects serialized JSON into a <script> tag. A CMS-authored string
 * containing `</script>` (or `<`/`>`/`&`) must NOT be able to break out of the
 * script element. These tests pin the escaping so a regression can't silently
 * reopen the XSS hole.
 */
import { render } from "@testing-library/react";
import JsonLd from "@/components/seo/JsonLd";

function scriptHtml(data: Record<string, unknown>): string {
  const { container } = render(<JsonLd data={data} />);
  const el = container.querySelector('script[type="application/ld+json"]');
  return el?.innerHTML ?? "";
}

describe("JsonLd", () => {
  it("escapes a </script> breakout attempt", () => {
    const html = scriptHtml({ name: "</script><script>alert(1)</script>" });
    // No raw closing/opening script tag survives in the serialized payload.
    expect(html).not.toMatch(/<\/script>/i);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("\\u003c"); // `<` was escaped
  });

  it("escapes < > & to unicode escapes", () => {
    const html = scriptHtml({ a: "<", b: ">", c: "&" });
    expect(html).toContain("\\u003c");
    expect(html).toContain("\\u003e");
    expect(html).toContain("\\u0026");
    expect(html).not.toContain("<");
    expect(html).not.toContain(">");
    expect(html).not.toContain("&");
  });

  it("escaped output is still valid JSON that round-trips", () => {
    const data = { name: "</script>", nested: { x: "<b>&</b>" }, n: 42 };
    const html = scriptHtml(data);
    const decoded = html
      .replace(/\\u003c/g, "<")
      .replace(/\\u003e/g, ">")
      .replace(/\\u0026/g, "&");
    expect(JSON.parse(decoded)).toEqual(data);
  });
});
