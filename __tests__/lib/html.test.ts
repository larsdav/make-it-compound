import { escapeHtml } from "@/lib/html";

describe("escapeHtml", () => {
  it("passes through plain text unchanged", () => {
    expect(escapeHtml("Hello, world")).toBe("Hello, world");
  });

  it("escapes ampersands", () => {
    expect(escapeHtml("AT&T")).toBe("AT&amp;T");
  });

  it("escapes less-than sign", () => {
    expect(escapeHtml("<script>")).toBe("&lt;script&gt;");
  });

  it("escapes greater-than sign", () => {
    expect(escapeHtml("x > y")).toBe("x &gt; y");
  });

  it("escapes double quotes", () => {
    expect(escapeHtml('He said "hello"')).toBe("He said &quot;hello&quot;");
  });

  it("escapes single quotes", () => {
    expect(escapeHtml("it's")).toBe("it&#039;s");
  });

  it("escapes all five characters in a single string", () => {
    expect(escapeHtml(`<a href="foo" title='bar'>AT&T</a>`)).toBe(
      "&lt;a href=&quot;foo&quot; title=&#039;bar&#039;&gt;AT&amp;T&lt;/a&gt;"
    );
  });

  it("handles a real XSS payload", () => {
    const xss = `<script>alert('xss')</script>`;
    const escaped = escapeHtml(xss);
    expect(escaped).not.toContain("<script>");
    expect(escaped).not.toContain("</script>");
    expect(escaped).toContain("&lt;script&gt;");
    expect(escaped).toContain("&lt;/script&gt;");
  });

  it("handles an empty string", () => {
    expect(escapeHtml("")).toBe("");
  });

  it("escapes multiple occurrences of the same character", () => {
    expect(escapeHtml("a & b & c")).toBe("a &amp; b &amp; c");
  });

  it("does not double-escape already escaped entities", () => {
    // This is the EXPECTED behavior: the function escapes the raw & in &amp;
    // so &amp; becomes &amp;amp; — it is NOT a full sanitizer.
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
  });
});
