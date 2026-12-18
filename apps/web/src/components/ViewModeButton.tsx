import { EarthIcon, PanelsTopLeftIcon } from "lucide-react";

import { Button } from "./ui/button";
import { useWorldModeStore, type ViewMode } from "./world/worldModeStore";

export const viewModes = {
  traditional: { label: "Traditional mode", Icon: PanelsTopLeftIcon },
  world: { label: "World mode", Icon: EarthIcon },
};

export function ViewModeButton({ to }: { readonly to: ViewMode }) {
  const { Icon, label } = viewModes[to];
  const setMode = useWorldModeStore((state) => state.setMode);
  const onMap = to === "traditional";
  const action = `Switch to ${label}`;
  return (
    <Button
      variant={onMap ? "glass" : "ghost-muted"}
      size={onMap ? "default" : "compact"}
      aria-label={action}
      title={action}
      onClick={() => setMode(to)}
    >
      <Icon />
      <span className={onMap ? "max-lg:sr-only" : undefined}>{label}</span>
    </Button>
  );
}
