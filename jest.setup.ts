import "@testing-library/jest-dom";
import fetchMock from "jest-fetch-mock";

fetchMock.enableMocks();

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
