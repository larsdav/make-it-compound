import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import PortalSidebar from "@/components/portal/PortalSidebar";
import { ThemeProvider } from "@/components/portal/ThemeProvider";

/**
 * /coach/* gate.
 *
 * Per spec: a customer who navigates here gets 404 (not 403) so they can't
 * confirm the route exists. Middleware also enforces this, but we double-check
 * in the layout as defense in depth.
 */
export default async function CoachLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "coach" && profile?.role !== "admin") {
    notFound();
  }

  return (
    <ThemeProvider>
      <div className="min-h-screen flex bg-stone-50 dark:bg-gray-950">
        <PortalSidebar
          isAdmin={profile.role === "admin"}
          userEmail={user.email ?? ""}
        />
        <main id="main-content" className="flex-1 min-w-0 pt-14 lg:pt-0">
          {children}
        </main>
      </div>
    </ThemeProvider>
  );
}
