/**
 * Client-side sync channel for one page's discussion-point widgets.
 *
 * The 🔖 flag buttons (ClientView budget rows + transactions table) and the
 * sidebar DiscussionPointsCard are separate client components with no shared
 * ancestor state, but every REST mutation returns the full refreshed list —
 * so whichever widget mutates simply broadcasts that list and the others
 * re-render from it. Module-level pub-sub is safe here because the client
 * detail page only ever shows ONE client at a time.
 */

import type { DiscussionPointResponse } from "@/schemas/api/responses";

type Listener = (points: DiscussionPointResponse[]) => void;

const listeners = new Set<Listener>();

export function broadcastDiscussionPoints(points: DiscussionPointResponse[]): void {
  for (const listener of listeners) listener(points);
}

export function subscribeDiscussionPoints(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
