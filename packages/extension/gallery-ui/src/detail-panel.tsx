/**
 * One visual, large: its image, where it came from and on what terms, the
 * prompt it was made with, and its styles. A style chip toggles it in the
 * look being made; "Add its styles" adds them all, "Pin to the look" pins
 * the visual, and "Start from this" opens the reference workflow on it.
 */
import {
  coverOf,
  creditOf,
  negativeOf,
  promptOf,
  sourceUrlOf,
  type GraphNode,
  type Library,
} from "@kb/gallery";
import { assetSrcUrl, cn, copyText, navigate } from "@kb/ui-sdk";
import { nodePath } from "@kb/views";

function CopyLine({ label, text }: { readonly label: string; readonly text: string }) {
  if (text === "") return null;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between">
        <span className="text-label text-faint-foreground">{label}</span>
        <button
          type="button"
          className="text-label text-faint-foreground hover:text-foreground"
          onClick={() => void copyText(text, label)}
        >
          Copy
        </button>
      </div>
      <p className="text-meta break-words whitespace-pre-wrap text-muted-foreground select-text">
        {text}
      </p>
    </div>
  );
}

function DetailActions({
  visual,
  source,
  hasStyles,
  pinned,
  onUseStyles,
  onPin,
  onStartFrom,
}: {
  readonly visual: GraphNode;
  readonly source: string | null;
  readonly hasStyles: boolean;
  readonly pinned: boolean;
  readonly onUseStyles: () => void;
  readonly onPin: () => void;
  readonly onStartFrom?: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      <button
        type="button"
        disabled={pinned}
        data-testid="gallery-pin"
        className="rounded-md border border-primary/40 px-2 py-0.5 text-label text-primary hover:bg-primary/10 disabled:opacity-50"
        onClick={onPin}
      >
        {pinned ? "Pinned to the look" : "Pin to the look"}
      </button>
      {onStartFrom !== undefined && (
        <button
          type="button"
          className="rounded-md border border-border px-2 py-0.5 text-label text-muted-foreground hover:bg-foreground/5"
          onClick={onStartFrom}
        >
          Start from this
        </button>
      )}
      <button
        type="button"
        className="rounded-md border border-border px-2 py-0.5 text-label text-muted-foreground hover:bg-foreground/5"
        onClick={() => navigate(nodePath(visual.id))}
      >
        Open node
      </button>
      {hasStyles && (
        <button
          type="button"
          className="rounded-md border border-border px-2 py-0.5 text-label text-muted-foreground hover:bg-foreground/5"
          onClick={onUseStyles}
        >
          Add its styles
        </button>
      )}
      {source !== null && (
        <a
          href={source}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-md border border-border px-2 py-0.5 text-label text-muted-foreground hover:bg-foreground/5"
        >
          Source ↗
        </a>
      )}
    </div>
  );
}

export function DetailPanel({
  visual,
  library,
  chosen,
  pinned,
  onToggle,
  onUseStyles,
  onPin,
  onStartFrom,
  onClose,
}: {
  readonly visual: GraphNode;
  readonly library: Library;
  readonly chosen: ReadonlySet<string>;
  /** Whether the look being made pins it. */
  readonly pinned: boolean;
  readonly onToggle: (styleId: string) => void;
  readonly onUseStyles: () => void;
  readonly onPin: () => void;
  /** Open the reference workflow on it. */
  readonly onStartFrom?: () => void;
  readonly onClose: () => void;
}) {
  const cover = coverOf(visual);
  const source = sourceUrlOf(visual);
  const styles = library.stylesOf.get(visual.id) ?? [];
  return (
    <div data-testid="gallery-detail" className="flex flex-col gap-3 p-3">
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-ui font-medium break-words text-foreground">{visual.text}</h2>
        <button
          type="button"
          className="shrink-0 text-label text-faint-foreground hover:text-muted-foreground"
          onClick={onClose}
        >
          Close
        </button>
      </div>
      {cover !== null && (
        <a href={assetSrcUrl(cover)} target="_blank" rel="noopener noreferrer">
          <img
            src={assetSrcUrl(cover)}
            alt={visual.text}
            className="max-h-96 w-full rounded-md border border-border object-contain"
          />
        </a>
      )}
      <DetailActions
        visual={visual}
        source={source}
        hasStyles={styles.length > 0}
        pinned={pinned}
        onUseStyles={onUseStyles}
        onPin={onPin}
        {...(onStartFrom === undefined ? {} : { onStartFrom })}
      />
      {creditOf(visual) !== "" && (
        <p className="text-label text-faint-foreground">{creditOf(visual)}</p>
      )}
      {styles.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {styles.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={chosen.has(id)}
              className={cn(
                "rounded-md px-1.5 py-0.5 text-label",
                chosen.has(id)
                  ? "bg-primary/10 text-primary"
                  : "bg-foreground/5 text-muted-foreground hover:text-foreground",
              )}
              onClick={() => onToggle(id)}
            >
              {library.styles.get(id)?.text ?? id}
            </button>
          ))}
        </div>
      )}
      <CopyLine label="Prompt" text={promptOf(visual)} />
      <CopyLine label="Negative prompt" text={negativeOf(visual)} />
    </div>
  );
}
