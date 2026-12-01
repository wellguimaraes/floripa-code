import { NotebookTextIcon } from "lucide-react";

/** A short recap of an idle thread at the end of the timeline. */
export function ThreadIdleSummary({ text }: { readonly text: string }) {
  return (
    <section
      aria-label="Thread recap"
      className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width) px-1 pt-2 pb-3"
    >
      <div className="flex flex-col gap-1 rounded-lg border bg-muted/40 px-3 py-2">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
          <NotebookTextIcon aria-hidden className="size-3.5" />
          Recap
        </span>
        <p className="whitespace-pre-wrap text-sm">{text}</p>
      </div>
    </section>
  );
}
