import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

/**
 * Runs on every request matched by `config.matcher` below.
 *
 * Responsibilities:
 *  1. Refresh the Supabase auth cookies (so server components see a valid session).
 *  2. Gate /app/* and /admin/* routes:
 *     - /app/*    → any signed-in user
 *     - /admin/*  → only role='admin'
 *
 * Marketing pages, the studio, and auth pages are untouched.
 */
export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Pass through all static/public assets immediately — never run auth on these.
  if (
    pathname === "/manifest.json" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    /\.(?:png|jpg|jpeg|svg|webp|ico|gif|woff|woff2|ttf|otf|eot|pdf|json|xml|txt|csv|xlsx)$/i.test(pathname)
  ) {
    return NextResponse.next();
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const isAppRoute = pathname.startsWith("/app");
  const isAdminRoute = pathname.startsWith("/admin");

  // If Supabase env vars are not configured, still protect /app and /admin
  // so unauthenticated users can't slip through to portal pages in production.
  if (!supabaseUrl || !supabaseAnonKey) {
    if (isAppRoute || isAdminRoute) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/auth/sign-in";
      redirectUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(redirectUrl);
    }
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value)
        );
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!isAppRoute && !isAdminRoute) {
    return response;
  }

  if (!user) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/auth/sign-in";
    redirectUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(redirectUrl);
  }

  if (isAdminRoute) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    if (profile?.role !== "admin") {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/app";
      return NextResponse.redirect(redirectUrl);
    }
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all paths except:
     *  - _next/static, _next/image, favicon, public assets
     *  - studio (Sanity)
     *  - api routes (they enforce their own auth)
     */
    "/((?!_next/static|_next/image|favicon.ico|studio|api|manifest.json|robots.txt|sitemap.xml|.*\\.(?:png|jpg|jpeg|svg|webp|ico|xlsx|pdf|json|xml|txt|woff|woff2)).*)",
  ],
};
