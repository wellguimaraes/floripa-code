import { ExternalLinkIcon } from "lucide-react";
import { readLocalApi } from "~/localApi";
import { Button } from "../ui/button";
import { MenuGroupLabel } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function PullRequestStackHeader({
  number,
  url,
  notice,
  stale = false,
}: {
  number: number;
  url?: string | undefined;
  notice?: string | null | undefined;
  stale?: boolean;
}) {
  return (
    <MenuGroupLabel>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <span>Stack #{number}</span>
          {url ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-tiny"
                    aria-label={`Open stack #${number} on host`}
                    onClick={() => void readLocalApi()?.shell.openExternal(url)}
                  />
                }
              >
                <ExternalLinkIcon aria-hidden />
              </TooltipTrigger>
              <TooltipPopup>Open stack on host</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
        {notice ? (
          <Tooltip>
            <TooltipTrigger render={<span role="status" className="text-xs font-normal" />}>
              {stale ? "May be stale" : "Refreshing…"}
            </TooltipTrigger>
            <TooltipPopup>{notice}</TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
    </MenuGroupLabel>
  );
}
