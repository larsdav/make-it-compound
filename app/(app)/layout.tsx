import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import PortalSidebar from "@/components/portal/PortalSidebar";
import { ThemeProvider } from "@/components/portal/ThemeProvider";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Middleware should have redirected already, but belt-and-suspenders.
  if (!user) redirect("/auth/sign-in");

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  return (
    <ThemeProvider>
      <div className="min-h-screen flex bg-brand-cream dark:bg-gray-950">
        <PortalSidebar
          isAdmin={profile?.role === "admin"}
          isCoach={profile?.role === "coach" || profile?.role === "admin"}
          userEmail={user.email ?? ""}
        />
        <main id="main-content" className="flex-1 min-w-0 pt-14 pb-16 lg:pt-0 lg:pb-0">
          {children}
        </main>
      </div>
    </ThemeProvider>
  );
}
