/**
 * Tests for the htmlToText fallback generator.
 *
 * Spam filters down-rank HTML-only mail and assistive tech depends on the
 * text alternative — we have to be sure the conversion produces something
 * a human can actually read across the styles we use in templates.
 */

jest.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: jest.fn(async () => ({ error: null })) }),
}));

import { htmlToText } from "@/lib/email";

describe("htmlToText", () => {
  it("strips inline tags and decodes the entities we emit", () => {
    const html = "<p>Hello <strong>Pat</strong> &amp; team — &quot;welcome&quot;.</p>";
    expect(htmlToText(html)).toBe(`Hello Pat & team — "welcome".`);
  });

  it("preserves paragraph breaks", () => {
    const html = "<p>Line one.</p><p>Line two.</p>";
    expect(htmlToText(html)).toBe("Line one.\nLine two.");
  });

  it("strips <style> blocks entirely", () => {
    const html = `<style>body{color:red}</style><p>Visible</p>`;
    expect(htmlToText(html)).toBe("Visible");
  });

  it("strips <script> blocks entirely", () => {
    const html = `<script>alert(1)</script><p>Safe</p>`;
    expect(htmlToText(html)).toBe("Safe");
  });

  it("collapses excessive whitespace (3+ newlines → single blank line)", () => {
    const html = `<div>   Some\n\n\n\n   spaced     out  text  </div>`;
    // Multiple blank lines collapse to a single paragraph break, multiple
    // spaces / tabs collapse to one, and indentation after newlines is
    // stripped so the plain-text version reads cleanly.
    expect(htmlToText(html)).toBe("Some\n\nspaced out text");
  });

  it("turns <br> into newlines", () => {
    const html = `Line1<br>Line2<br/>Line3`;
    expect(htmlToText(html)).toBe("Line1\nLine2\nLine3");
  });

  it("renders a realistic transactional template into readable text", () => {
    const html = `
<!DOCTYPE html><html><body>
  <div>
    <h1>Welcome, Pat</h1>
    <p>You&apos;re all set up. A few first moves:</p>
    <ul>
      <li>Connect your bank.</li>
      <li>Set a goal.</li>
    </ul>
    <a href="https://example.com">Open Compound</a>
  </div>
</body></html>`;
    const text = htmlToText(html);
    expect(text).toContain("Welcome, Pat");
    expect(text).toContain("You're all set up.");
    expect(text).toContain("Connect your bank.");
    expect(text).toContain("Set a goal.");
    expect(text).toContain("Open Compound");
    // No raw HTML survives.
    expect(text).not.toMatch(/<[a-z]/i);
  });
});
