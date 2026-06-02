import { Redirect } from "expo-router";

/**
 * Bare `/` entry redirects into the auth stack. RouteGuard in _layout
 * will bounce to (app) immediately if a session exists.
 */
export default function Index() {
  return <Redirect href="/(auth)/sign-in" />;
}
