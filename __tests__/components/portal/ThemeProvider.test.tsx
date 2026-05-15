import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider, useTheme } from "@/components/portal/ThemeProvider";

const LS_KEY = "mic-theme";

// Stub localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, val: string) => { store[key] = val; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
  };
})();

Object.defineProperty(window, "localStorage", { value: localStorageMock });

// Stub matchMedia (not available in jsdom)
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: jest.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

function ThemeConsumer() {
  const { theme, resolvedTheme, setTheme, toggle } = useTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="resolved">{resolvedTheme}</span>
      <button onClick={() => setTheme("dark")}>Set Dark</button>
      <button onClick={() => setTheme("light")}>Set Light</button>
      <button onClick={() => setTheme("system")}>Set System</button>
      <button onClick={toggle}>Toggle</button>
    </div>
  );
}

describe("ThemeProvider", () => {
  beforeEach(() => {
    localStorageMock.clear();
    document.documentElement.classList.remove("dark");
  });

  it("renders children", () => {
    render(
      <ThemeProvider>
        <span>hello</span>
      </ThemeProvider>
    );
    expect(screen.getByText("hello")).toBeInTheDocument();
  });

  it("defaults to system theme", () => {
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    expect(screen.getByTestId("theme").textContent).toBe("system");
  });

  it("reads persisted theme from localStorage", () => {
    localStorageMock.setItem(LS_KEY, "dark");
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    expect(screen.getByTestId("theme").textContent).toBe("dark");
  });

  it("sets dark theme and applies .dark class to documentElement", async () => {
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    await userEvent.click(screen.getByText("Set Dark"));
    expect(screen.getByTestId("theme").textContent).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("sets light theme and removes .dark class", async () => {
    document.documentElement.classList.add("dark");
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    await userEvent.click(screen.getByText("Set Light"));
    expect(screen.getByTestId("theme").textContent).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("persists theme selection to localStorage", async () => {
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    await userEvent.click(screen.getByText("Set Dark"));
    expect(localStorageMock.getItem(LS_KEY)).toBe("dark");
  });

  it("sets system theme", async () => {
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    await userEvent.click(screen.getByText("Set System"));
    expect(screen.getByTestId("theme").textContent).toBe("system");
  });

  it("toggle cycles through light → dark → system", async () => {
    localStorageMock.setItem(LS_KEY, "light");
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    // Start: light → toggle → dark
    await userEvent.click(screen.getByText("Toggle"));
    expect(screen.getByTestId("theme").textContent).toBe("dark");

    // dark → toggle → system
    await userEvent.click(screen.getByText("Toggle"));
    expect(screen.getByTestId("theme").textContent).toBe("system");

    // system → toggle → light
    await userEvent.click(screen.getByText("Toggle"));
    expect(screen.getByTestId("theme").textContent).toBe("light");
  });

  it("resolvedTheme is light when system prefers light", () => {
    (window.matchMedia as jest.Mock).mockImplementation((q: string) => ({
      matches: q === "(prefers-color-scheme: dark)" ? false : true,
      media: q,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    expect(screen.getByTestId("resolved").textContent).toBe("light");
  });

  it("resolvedTheme is dark when system prefers dark", () => {
    (window.matchMedia as jest.Mock).mockImplementation((q: string) => ({
      matches: q === "(prefers-color-scheme: dark)" ? true : false,
      media: q,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));
    localStorageMock.setItem(LS_KEY, "system");
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>
    );
    expect(screen.getByTestId("resolved").textContent).toBe("dark");
  });

  it("returns default context values when useTheme is used outside ThemeProvider", () => {
    // useTheme uses a default context value (no throw), so it renders gracefully
    render(<ThemeConsumer />);
    // Default context: theme="system", resolvedTheme="light"
    expect(screen.getByTestId("theme").textContent).toBe("system");
  });
});
