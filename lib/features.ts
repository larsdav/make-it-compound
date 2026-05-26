import { getEnvAsync } from "@/lib/cf-context";

export async function isFeatureEnabled(key: string, fallback = false): Promise<boolean> {
  try {
    const env = await getEnvAsync();
    return await env.FLAGS.getBooleanValue(key, fallback);
  } catch {
    return fallback;
  }
}

export async function isFeatureEnabledFor(
  key: string,
  userId: string,
  fallback = false,
): Promise<boolean> {
  try {
    const env = await getEnvAsync();
    return await env.FLAGS.getBooleanValue(key, fallback, { targetingKey: userId });
  } catch {
    return fallback;
  }
}
