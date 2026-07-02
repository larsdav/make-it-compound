import { AdminTableSkeleton } from "@/components/skeletons";

export default function AdminOrphanedItemsLoading() {
  return <AdminTableSkeleton rows={6} cols={5} titleWidth="w-56" />;
}
