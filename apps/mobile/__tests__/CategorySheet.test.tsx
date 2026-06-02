/**
 * CategorySheet — list renders categories, calls onSelect with id or null,
 * skips archived rows, shows the active row with a ✓.
 */

import { fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockListCategories = jest.fn();
jest.mock("@/api/endpoints", () => ({
  listCategories: (...args: unknown[]) => mockListCategories(...args),
}));

import { CategorySheet } from "@/components/CategorySheet";

function wrapWithQuery() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }
  return Wrapper;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListCategories.mockResolvedValue({
    categories: [
      { id: "c1", name: "Groceries", icon: "🛒", isIncome: false, kind: "expense", flowRole: null, taxLine: null, archivedAt: null, createdAt: "" },
      { id: "c2", name: "Salary",    icon: "💼", isIncome: true,  kind: "income",  flowRole: null, taxLine: null, archivedAt: null, createdAt: "" },
      { id: "c3", name: "Old",       icon: "•",  isIncome: false, kind: "expense", flowRole: null, taxLine: null, archivedAt: "2024-01-01", createdAt: "" },
    ],
  });
});

describe("<CategorySheet />", () => {
  it("renders an Uncategorize option + every non-archived category", async () => {
    const Wrapper = wrapWithQuery();
    render(
      <Wrapper>
        <CategorySheet visible onClose={() => {}} onSelect={() => {}} />
      </Wrapper>,
    );
    expect(await screen.findByText("Groceries")).toBeTruthy();
    expect(screen.queryByText("Salary")).toBeTruthy();
    expect(screen.queryByText("Uncategorized")).toBeTruthy();
    // Archived "Old" must be excluded
    expect(screen.queryByText("Old")).toBeNull();
  });

  it("calls onSelect(null) when Uncategorize is tapped", async () => {
    const onSelect = jest.fn();
    const onClose  = jest.fn();
    const Wrapper = wrapWithQuery();
    render(
      <Wrapper>
        <CategorySheet visible onClose={onClose} onSelect={onSelect} />
      </Wrapper>,
    );
    const row = await screen.findByTestId("category-none");
    fireEvent.press(row);
    expect(onSelect).toHaveBeenCalledWith(null);
    expect(onClose).toHaveBeenCalled();
  });

  it("calls onSelect(<id>) for a real category", async () => {
    const onSelect = jest.fn();
    const Wrapper = wrapWithQuery();
    render(
      <Wrapper>
        <CategorySheet visible onClose={() => {}} onSelect={onSelect} />
      </Wrapper>,
    );
    fireEvent.press(await screen.findByTestId("category-c1"));
    expect(onSelect).toHaveBeenCalledWith("c1");
  });

  it("can hide the Uncategorize option via allowNone=false", async () => {
    const Wrapper = wrapWithQuery();
    render(
      <Wrapper>
        <CategorySheet visible onClose={() => {}} onSelect={() => {}} allowNone={false} />
      </Wrapper>,
    );
    expect(await screen.findByText("Groceries")).toBeTruthy();
    expect(screen.queryByTestId("category-none")).toBeNull();
  });
});
