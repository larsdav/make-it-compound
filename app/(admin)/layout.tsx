import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import AdminSidebar from "@/components/portal/AdminSidebar";
import { ThemeProvider } from "@/components/portal/ThemeProvider";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  // Fail closed if the proxy briefly returns Cloudflare's 1105 HTML —
  // treat any error as "not admin" and bounce to /app.
  let profile: { role: string } | null = null;
  try {
    const env = await getEnvAsync();
    profile = await env.DB_CORE
      .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string }>();
  } catch (err) {
    console.error("[(admin)/layout] profile lookup failed:", err instanceof Error ? err.message : err);
  }

  if (profile?.role !== "admin") redirect("/app");

  return (
    <ThemeProvider>
      <div className="min-h-screen flex bg-stone-50 dark:bg-gray-950">
        <AdminSidebar userEmail={user.email ?? ""} />
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 pt-14 lg:pt-0 outline-none">
          {children}
        </main>
      </div>
    </ThemeProvider>
  );
}
