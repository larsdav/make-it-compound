import "@testing-library/jest-dom";
import fetchMock from "jest-fetch-mock";
import { TextEncoder as NodeTextEncoder, TextDecoder as NodeTextDecoder } from "node:util";

fetchMock.enableMocks();

// jsdom doesn't provide TextEncoder/TextDecoder. Several of our libs (Plaid
// webhook hashing, data export serialisation) need them at module load time.
if (typeof globalThis.TextEncoder === "undefined") {
  (globalThis as unknown as { TextEncoder: typeof NodeTextEncoder }).TextEncoder = NodeTextEncoder;
}
if (typeof globalThis.TextDecoder === "undefined") {
  (globalThis as unknown as { TextDecoder: typeof NodeTextDecoder }).TextDecoder = NodeTextDecoder as unknown as typeof NodeTextDecoder;
}

// Polyfill Response.json static method (added in Node 18 / Fetch spec update)
if (typeof Response !== "undefined" && typeof Response.json !== "function") {
  (Response as unknown as { json: (data: unknown, init?: ResponseInit) => Response }).json = (
    data: unknown,
    init?: ResponseInit
  ) => new Response(JSON.stringify(data), {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers as Record<string, string> ?? {}) },
  });
}

// Silence console.error in tests unless the test explicitly checks it
const originalError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    if (
      typeof args[0] === "string" &&
      (args[0].includes("Warning:") || args[0].includes("ReactDOM.render"))
    ) {
      return;
    }
    originalError(...args);
  };
});
afterAll(() => {
  console.error = originalError;
});
