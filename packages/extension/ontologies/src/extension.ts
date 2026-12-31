import { Effect } from "effect";
import {
  ActionPoint,
  declarationPlugin,
  defineExtension,
  familyTags,
  provideAction,
  viewDef,
} from "@kb/contracts";
import { seededCommand, seededField, seededTag, SYSTEM_IDS } from "@kb/model";
import { definePlugin } from "@kb/plugin";
import { ONTOLOGY_IDS as ids } from "./ids.ts";
import { ONTOLOGY_TARGET_QUERY } from "./ontology.ts";
import { ONTOLOGY_NAMESPACE, OntologyListView, OntologyScopeView } from "./views.ts";
import { ontologyMembersDef, ontologyMembersEffect } from "./members.ts";

export const ontologiesExtension = defineExtension({
  name: "ontologies",
  label: "Ontologies",
  manifest: { description: "Define a set of nodes and explore it in the outline or graph." },
  tags: ["ontologies"],
  optional: { byDefault: "on" },
  views: [viewDef(OntologyListView), viewDef(OntologyScopeView)],
  seed: (at) => {
    const owned = { show: "never" } as const;
    const fields = [
      seededField(ids.ontoIncludeField, "onto.include", "ref", at, {
        ...owned,
        props: {
          [SYSTEM_IDS.targetTagField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        },
      }),
      seededField(ids.ontoMemberField, "onto.member", "ref", at, owned),
      seededField(ids.ontoExcludeField, "onto.exclude", "ref", at, owned),
      seededField(ids.ontoExtendsField, "onto.extends", "ref", at, {
        ...owned,
        props: {
          [SYSTEM_IDS.targetQueryField]: [{ t: "str", v: ONTOLOGY_TARGET_QUERY }],
          [SYSTEM_IDS.acyclicField]: [{ t: "bool", v: true }],
        },
      }),
      seededField(ids.ontoQueryField, "onto.query", "text", at, { ...owned, one: true }),
      seededField(ids.ontoClosureField, "onto.closure", "text", at, { ...owned, one: true }),
    ];
    return [
      ...fields,
      seededTag(
        ids.ontologyTag,
        "ontology",
        fields.map((field) => field.id),
        at,
      ),
      seededCommand(ids.cmdNewOntology, "New ontology", at),
      seededCommand(ids.cmdEnterOntology, "Enter ontology…", at),
      seededCommand(ids.cmdExitOntology, "Exit ontology", at),
    ];
  },
});

export const ontologiesServerPlugin = definePlugin({
  name: ontologiesExtension.name,
  tags: familyTags(ontologiesExtension),
  // Tool listings omit aliases. Keep the published action id as the contribution itself.
  namespace: ONTOLOGY_NAMESPACE,
  apply: (ctx) =>
    Effect.all(
      [
        ctx.plugin(declarationPlugin(ontologiesExtension)),
        ctx.contribute(
          ActionPoint,
          provideAction({
            ...ontologyMembersDef,
            effect: ontologyMembersEffect,
          }),
        ),
      ],
      { discard: true },
    ),
});
