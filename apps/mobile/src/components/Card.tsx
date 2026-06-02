import { StyleSheet, View, type ViewProps } from "react-native";
import { colors } from "@/theme/colors";

/** White surface with subtle border. Use as the container for grouped rows. */
export function Card({ style, children, ...rest }: ViewProps) {
  return (
    <View {...rest} style={[styles.card, style]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface.card,
    borderRadius:    16,
    borderWidth:     1,
    borderColor:     colors.surface.border,
    overflow:        "hidden",
  },
});
