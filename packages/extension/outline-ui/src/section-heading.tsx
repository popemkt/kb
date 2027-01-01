/**
 * A page section's heading (References, Schema, a family's section, a tag's
 * fields): a line of the outline at depth 0 with an empty glyph column, so
 * its words start on the text column the page's rows start on (DESIGN-UI.md
 * → Outline layout). Every section of a page is titled with it.
 *
 * A section that folds (References) puts its caret in that glyph column,
 * where a row's bullet is, and the whole line opens or closes it. What can
 * be done with the whole list stands at the line's end, in a width of its
 * own, so the words wrap before it.
 */
import type { ReactNode } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import { cn, GLYPH_COLUMN, OutlineLine, Reveal, type TagBadge, TagChip } from "@kb/ui-sdk";
import { SECTION_BUTTON } from "./section-lines";

/** Whether the section's body is shown, and how to switch it. */
interface SectionDisclosure {
  readonly open: boolean;
  readonly toggle: () => void;
}

export function SectionHeading({
  children,
  tags,
  count,
  disclosure,
  action,
  atRest = false,
}: {
  readonly children: ReactNode;
  /** The tags every row of the section carries, said here once. */
  readonly tags?: readonly TagBadge[];
  /** How many the section holds, after its name: a number, or a short summary. */
  readonly count?: ReactNode;
  /** The section folds, by this line; closed, its heading is all it draws. */
  readonly disclosure?: SectionDisclosure;
  /** What can be done with the section's list (Open as query). */
  readonly action?: ReactNode;
  /** The action shows without being pointed at: it says something, too. */
  readonly atRest?: boolean;
}) {
  const title = (
    <>
      {children}
      {tags?.map((tag) => (
        <TagChip key={tag.id} tag={tag} className="ml-1.5 normal-case tracking-normal" />
      ))}
      {count === undefined ? null : (
        <span className="ml-1.5 font-normal normal-case tracking-normal">({count})</span>
      )}
    </>
  );
  /** `heading` with the action beside it, which adds nothing to the line's height. */
  const withAction = (heading: ReactNode) =>
    action === undefined ? (
      heading
    ) : (
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">{heading}</div>
        <Reveal
          by={atRest ? null : "node"}
          touch="rest"
          className="-my-1 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {action}
        </Reveal>
      </div>
    );
  if (disclosure === undefined) {
    return (
      <OutlineLine
        depth={0}
        className="group/node mt-3 mb-1"
        text={withAction(<h2 className="text-meta kb-label text-faint-foreground">{title}</h2>)}
      />
    );
  }
  const { open, toggle } = disclosure;
  return (
    <OutlineLine
      depth={0}
      className="group/heading group/node mt-3 mb-1 cursor-pointer"
      onClick={toggle}
      glyph={
        <CaretRightIcon
          size={10}
          weight="bold"
          aria-hidden
          className={cn(
            "text-faint-foreground transition-transform duration-100 group-hover/heading:text-muted-foreground",
            open && "rotate-90",
          )}
        />
      }
      text={withAction(
        // As tall as the glyph column, so the caret centres on the words.
        <h2
          className="flex items-center text-meta kb-label text-faint-foreground group-hover/heading:text-muted-foreground transition-colors duration-100"
          style={{ minHeight: GLYPH_COLUMN.height }}
        >
          {/* The click reaches the line, so caret, words and button are one target. */}
          <button
            type="button"
            className="cursor-pointer rounded-xs text-left uppercase"
            aria-expanded={open}
            {...SECTION_BUTTON}
          >
            {title}
          </button>
        </h2>,
      )}
    />
  );
}
