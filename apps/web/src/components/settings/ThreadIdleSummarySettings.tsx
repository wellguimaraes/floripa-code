import { type EnvironmentId, THREAD_IDLE_SUMMARY_AFTER_MINUTES } from "@t3tools/contracts";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const OFF = "off";

const durationLabel = (minutes: number) =>
  minutes < 60
    ? `After ${minutes} minutes`
    : `After ${minutes / 60} hour${minutes === 60 ? "" : "s"}`;

/** How long a thread sits idle before it gets a recap at the end of the chat. */
export function ThreadIdleSummarySettings({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const afterMinutes = useEnvironmentSettings(
    environmentId,
    (settings) => settings.threadIdleSummaryAfterMinutes,
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save thread recaps",
  });
  const [saving, setSaving] = useState(false);
  const value = afterMinutes === null ? OFF : String(afterMinutes);
  const presets: ReadonlyArray<number> = THREAD_IDLE_SUMMARY_AFTER_MINUTES;
  const items = [
    { value: OFF, label: "Off" },
    // A value set outside the presets stays visible and selected.
    ...(afterMinutes === null || presets.includes(afterMinutes)
      ? presets
      : [...presets, afterMinutes]
    )
      .toSorted((left, right) => left - right)
      .map((minutes) => ({ value: String(minutes), label: durationLabel(minutes) })),
  ];

  const save = async (next: string) => {
    setSaving(true);
    try {
      await updateSettings({
        environmentId,
        input: { patch: { threadIdleSummaryAfterMinutes: next === OFF ? null : Number(next) } },
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection title="Thread recaps">
      <SettingsRow
        {...searchableSetting("thread-idle-summary")}
        serverScoped
        description="When a thread sits idle after the agent finishes, write a short recap at the end of the chat so you can pick it up again. Uses the text generation model."
        control={
          <Select
            value={value}
            items={items}
            disabled={saving || readOnly}
            onValueChange={(next: string | null) => {
              if (next !== null && next !== value) void save(next);
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-56" aria-label="Recap idle threads">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {items.map((item) => (
                <SelectItem hideIndicator key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}
