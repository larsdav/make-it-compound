import { useQuery } from "@tanstack/react-query";
import { listCategories } from "@/api/endpoints";
import { qk } from "@/api/queryClient";

export function useCategories() {
  return useQuery({
    queryKey: qk.categories,
    queryFn:  () => listCategories().then((r) => r.categories),
    staleTime: 5 * 60_000,
  });
}
