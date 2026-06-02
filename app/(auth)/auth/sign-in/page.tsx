import { redirect } from "next/navigation";

/**
 * Permanent redirect to the canonical login URL.
 * Existing magic-link emails still land here — we forward them straight
 * through with all search params intact so error codes and next= paths work.
 */
export default async function SignInRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const qs = new URLSearchParams(
    Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined),
  ).toString();
  redirect(qs ? `/login?${qs}` : "/login");
}
