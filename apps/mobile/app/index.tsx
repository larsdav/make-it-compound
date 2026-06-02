import { ActivityIndicator, StyleSheet, View } from "react-native";
import { colors } from "@/theme/colors";

/**
 * Bare `/` entry. Renders a neutral loader and lets RouteGuard (in _layout)
 * own all redirects — it waits for the root navigator to mount before calling
 * router.replace, so a session restored synchronously from storage lands on
 * (app) and a signed-out user lands on (auth) without the "navigate before
 * mounting the Root Layout" crash that a synchronous <Redirect> here caused.
 */
export default function Index() {
  return (
    <View style={styles.container}>
      <ActivityIndicator color={colors.brand.green} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface.background,
    justifyContent: "center",
    alignItems: "center",
  },
});
