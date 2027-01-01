/**
 * The sections families contribute below a node's outline, for the tags it
 * is (`NodeSectionPoint`; DESIGN-UI.md → Node pages → sections below the
 * outline). Each is titled as References is, and its body, which may be a
 * chunk of its own, loads in place. One that is another node's outline is
 * drawn as rows of this page, its body beside the title.
 */
import type { ComponentType } from "react";
import {
  contributionMark,
  LazyPart,
  lazy,
  NodeSectionPoint,
  pointMark,
  useNodeSections,
} from "@kb/ui-sdk";
import { useOutlineHost } from "./outline-host";
import { sectionHostOf } from "./outline-hosts";
import type { SectionFieldsProps } from "./section-host";
import { SectionHeading } from "./section-heading";
import { SECTION_HOST, SECTION_ROOT } from "./section-lines";

const SectionOutline = lazy(() => import("./section-outline"));

export function NodeSections({
  nodeId,
  Fields,
}: {
  readonly nodeId: string;
  /** The fields a definition gives, over the rows of the outline that holds their values. */
  readonly Fields?: ComponentType<SectionFieldsProps>;
}) {
  const sections = useNodeSections(nodeId);
  const host = useOutlineHost();
  const holds = sections.some(({ outline }) => outline !== undefined);
  return (
    <>
      {!holds && Fields && <Fields nodeId={nodeId} />}
      {sections.map((section) => {
        const { id, title, outline, Component } = section;
        const body = (
          <LazyPart>
            <Component id={nodeId} />
          </LazyPart>
        );
        return (
          <section
            key={id}
            className={outline ? "node-section mb-4" : "node-section"}
            data-node-section={id}
            {...(outline && {
              [SECTION_HOST]: sectionHostOf(host, id),
              [SECTION_ROOT]: outline.root(nodeId),
            })}
            {...pointMark(NodeSectionPoint)}
            {...contributionMark([NodeSectionPoint, id])}
          >
            <SectionHeading action={outline && body} atRest>
              {title}
            </SectionHeading>
            {outline === undefined ? (
              body
            ) : (
              <LazyPart>
                <SectionOutline nodeId={nodeId} section={{ ...section, outline }} Fields={Fields} />
              </LazyPart>
            )}
          </section>
        );
      })}
    </>
  );
}
