/**
 * Renders a JSON-LD structured-data block.
 *
 * The serialized JSON is injected into a <script> tag, so any `<`, `>`, or `&`
 * in string values (e.g. CMS-authored blog titles/descriptions from Sanity)
 * could otherwise break out of the script element — a `</script>` inside a
 * field would terminate the tag early. We escape those characters to their
 * unicode-escape forms, which are valid inside a JSON string and inert in HTML.
 */
function serialize(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

export default function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serialize(data) }}
    />
  );
}
