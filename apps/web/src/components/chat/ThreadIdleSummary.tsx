import { NotebookTextIcon } from "lucide-react";

/** A short recap of an idle thread at the end of the timeline, one point per line. */
export function ThreadIdleSummary({ text }: { readonly text: string }) {
  const points = text.split("\n").filter((point) => point.trim() !== "");
  return (
    <section
      aria-label="Thread recap"
      className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width) px-1 pt-2 pb-3"
    >
      <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/40 px-3 py-2">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
          <NotebookTextIcon aria-hidden className="size-3.5" />
          Recap
        </span>
        <ul className="flex flex-col gap-1 text-sm">
          {points.map((point) => (
            <li key={point} className="flex gap-2">
              <span aria-hidden className="text-muted-foreground">
                •
              </span>
              <span className="min-w-0">{point}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
