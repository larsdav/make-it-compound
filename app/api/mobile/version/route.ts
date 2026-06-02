/**
 * GET /api/mobile/version
 *
 * Soft + hard upgrade gate for native clients. Mobile calls this on app
 * launch and on app foreground. Server responds with:
 *
 *   {
 *     minimum:    "1.2.0",  // app MUST be >= this; below = blocked
 *     latest:     "1.4.1",  // newest released; below latest = nudge
 *     storeUrl:   "https://apps.apple.com/.../id..." | "https://play..."
 *     message?:   "...",    // optional banner copy
 *     maintenance?: true,   // optional service-down hint
 *   }
 *
 * Public (no auth) — the version check has to work before login, including
 * when the user's token has expired and the only path forward is a
 * forced upgrade.
 *
 * Inputs:
 *   ?platform=ios|android
 *   ?version=x.y.z         (the caller's current app version)
 *
 * Backed by KV so the values can be updated without a deploy. Keys:
 *   mobile:version:ios       JSON { minimum, latest, storeUrl }
 *   mobile:version:android   JSON { minimum, latest, storeUrl }
 *   mobile:version:message   plain string (optional, both platforms)
 *   mobile:maintenance       "1" when set, anything else = off
 *
 * No KV values set yet → returns conservative defaults (everything ok)
 * so a fresh deploy never blocks an existing user.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.mobile.version" });

const querySchema = z.object({
  platform: z.enum(["ios", "android"]),
  version:  z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
});

interface VersionConfig {
  minimum:  string;
  latest:   string;
  storeUrl: string;
}

const DEFAULTS: Record<"ios" | "android", VersionConfig> = {
  ios: {
    minimum:  "0.0.0",
    latest:   "0.0.0",
    storeUrl: "https://apps.apple.com/app/id0",
  },
  android: {
    minimum:  "0.0.0",
    latest:   "0.0.0",
    storeUrl: "https://play.google.com/store/apps/details?id=com.makeitcompound.app",
  },
};

/** Compare semver-like "x.y.z" strings. Returns -1 / 0 / 1. */
function compareVersion(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const av = pa[i] ?? 0;
    const bv = pb[i] ?? 0;
    if (av < bv) return -1;
    if (av > bv) return 1;
  }
  return 0;
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return badRequest("Invalid query", parsed.error.flatten());
  const { platform, version: callerVersion } = parsed.data;

  const env = await getEnvAsync();

  let config: VersionConfig = DEFAULTS[platform];
  let message: string | null = null;
  let maintenance = false;

  try {
    const [configRaw, msgRaw, maintRaw] = await Promise.all([
      env.KV_CACHE.get(`mobile:version:${platform}`),
      env.KV_CACHE.get("mobile:version:message"),
      env.KV_CACHE.get("mobile:maintenance"),
    ]);
    if (configRaw) {
      try {
        const parsedConfig = JSON.parse(configRaw) as Partial<VersionConfig>;
        config = {
          minimum:  parsedConfig.minimum  ?? DEFAULTS[platform].minimum,
          latest:   parsedConfig.latest   ?? DEFAULTS[platform].latest,
          storeUrl: parsedConfig.storeUrl ?? DEFAULTS[platform].storeUrl,
        };
      } catch {
        // Malformed KV value — fall back to defaults rather than 500.
      }
    }
    if (msgRaw)   message     = msgRaw;
    if (maintRaw) maintenance = maintRaw === "1";
  } catch (err) {
    log.error("kv_read_failed", { platform, err });
    return serverError();
  }

  const body: {
    minimum:      string;
    latest:       string;
    storeUrl:     string;
    blocked:      boolean;
    updateAvailable: boolean;
    message?:     string;
    maintenance?: true;
  } = {
    minimum:         config.minimum,
    latest:          config.latest,
    storeUrl:        config.storeUrl,
    blocked:         callerVersion ? compareVersion(callerVersion, config.minimum) < 0 : false,
    updateAvailable: callerVersion ? compareVersion(callerVersion, config.latest) < 0  : false,
  };
  if (message)     body.message     = message;
  if (maintenance) body.maintenance = true;

  return NextResponse.json(body, {
    headers: {
      // Short cache so a KV flip propagates within a minute, but the
      // endpoint isn't hammered by every app launch.
      "Cache-Control": "public, max-age=60",
    },
  });
}
