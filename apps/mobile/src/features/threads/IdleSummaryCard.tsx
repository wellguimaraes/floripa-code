import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { SymbolView } from "../../components/AppSymbol";

/** The recap of an idle thread, above the composer until dismissed or new work starts. */
export function IdleSummaryCard({
  text,
  onDismiss,
}: {
  readonly text: string;
  readonly onDismiss: () => void;
}) {
  return (
    <View className="px-4 pb-3">
      <View className="flex-row items-start gap-3 rounded-[20px] border-continuous bg-card p-4">
        <SymbolView
          name="doc.text"
          size={16}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <View className="min-w-0 flex-1 gap-1">
          <Text className="text-xs text-foreground-muted">Recap</Text>
          <Text selectable className="text-sm text-foreground">
            {text}
          </Text>
        </View>
        <Pressable
          accessibilityLabel="Dismiss recap"
          accessibilityRole="button"
          hitSlop={12}
          onPress={onDismiss}
          className="p-1 active:opacity-60"
        >
          <SymbolView
            name="xmark"
            size={14}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      </View>
    </View>
  );
}
