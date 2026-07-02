import { useCallback } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { DiscussionPoint, DiscussionPointsResponse } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";

type ItemType = DiscussionPoint["itemType"];

/**
 * 🔖 discussion points for one client — the SYNCED replacement for the old
 * device-local flag Sets on the coach budget/transactions screens (2026-07-01).
 * Flags now persist server-side (compound-sessions) so phone prep survives
 * reinstalls and shows on the web client dashboard during the session.
 *
 * Toggle is optimistic: the cache flips immediately, and every server
 * mutation responds with the refreshed list which settles it. On error the
 * next refetch corrects the cache (no manual rollback bookkeeping).
 */
export function useDiscussionPoints(clientId: string) {
  const key = queryKeys.coach.clients.discussionPoints(clientId);

  const query = useQuery({
    queryKey: key,
    queryFn: () => api.coach.discussionPoints.list(clientId),
    enabled: clientId.length > 0,
    staleTime: 60 * 1000,
  });

  const points = query.data?.points ?? [];

  const isFlagged = useCallback(
    (itemType: ItemType, itemId: string) =>
      points.some((p) => p.itemType === itemType && p.itemId === itemId),
    [points],
  );

  const mutation = useMutation({
    mutationFn: async (input: {
      itemType: ItemType;
      itemId: string;
      label: string;
      detail?: string | null;
      flagged: boolean; // desired end state
    }) =>
      input.flagged
        ? api.coach.discussionPoints.add(clientId, input)
        : api.coach.discussionPoints.remove(clientId, input.itemType, input.itemId),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<DiscussionPointsResponse>(key, (old) => {
        const rest = (old?.points ?? []).filter(
          (p) => !(p.itemType === input.itemType && p.itemId === input.itemId),
        );
        if (!input.flagged) return { points: rest };
        const optimistic: DiscussionPoint = {
          id: `optimistic-${input.itemType}-${input.itemId}`,
          itemType: input.itemType,
          itemId: input.itemId,
          label: input.label,
          detail: input.detail ?? null,
          createdAt: new Date().toISOString(),
        };
        return { points: [optimistic, ...rest] };
      });
    },
    onSuccess: (data) => queryClient.setQueryData(key, data),
    onError: () => void queryClient.invalidateQueries({ queryKey: key }),
  });

  const toggle = useCallback(
    (itemType: ItemType, itemId: string, label: string, detail?: string | null) =>
      mutation.mutate({
        itemType,
        itemId,
        label,
        detail,
        flagged: !isFlagged(itemType, itemId),
      }),
    [mutation, isFlagged],
  );

  return { points, isFlagged, toggle, isLoading: query.isLoading };
}
