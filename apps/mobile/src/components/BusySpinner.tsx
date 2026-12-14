import { useEffect } from "react";
import type { ColorValue } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

// Lucide's loader-circle, the web's spinner glyph.
function LoaderCircleGlyph(props: { readonly size: number; readonly color?: ColorValue }) {
  return (
    <Svg width={props.size} height={props.size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M21 12a9 9 0 1 1-6.219-8.56"
        stroke={props.color ?? "currentColor"}
        strokeWidth={2.5}
        strokeLinecap="round"
      />
    </Svg>
  );
}

const LoaderCircle = withUniwind(LoaderCircleGlyph);

/**
 * Spinning loader-circle for agent work in progress. The turn runs on the UI
 * thread and holds still under the system's reduce-motion setting. Tint with
 * an `accent-*` class through `colorClassName`.
 */
export function BusySpinner(props: { readonly size: number; readonly colorClassName: string }) {
  const rotation = useSharedValue(0);
  useEffect(() => {
    rotation.value = withRepeat(
      withTiming(360, { duration: 900, easing: Easing.linear, reduceMotion: ReduceMotion.System }),
      -1,
      false,
      undefined,
      ReduceMotion.System,
    );
    return () => cancelAnimation(rotation);
  }, [rotation]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));
  return (
    <Animated.View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[{ width: props.size, height: props.size }, style]}
    >
      <LoaderCircle size={props.size} colorClassName={props.colorClassName} />
    </Animated.View>
  );
}
