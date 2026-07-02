import { AdminTableSkeleton } from "@/components/skeletons";

export default function AdminUsersLoading() {
  return <AdminTableSkeleton rows={8} cols={7} titleWidth="w-32" />;
}
