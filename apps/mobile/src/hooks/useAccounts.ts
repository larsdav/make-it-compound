import { useQuery } from "@tanstack/react-query";
import { listAccounts } from "@/api/endpoints";
import { qk } from "@/api/queryClient";

export function useAccounts() {
  return useQuery({
    queryKey: qk.accounts.all,
    queryFn:  () => listAccounts().then((r) => r.accounts),
  });
}
