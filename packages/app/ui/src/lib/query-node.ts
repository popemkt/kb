/**
 * What a query node minted in the UI asks at first: every node, no
 * conditions yet. It is the query the builder writes for no conditions
 * (`lowerIr([])`), on one line, so the node opens in the Conditions tab with
 * nothing to say yet. What a query node is (its field, its EDN and limit) is
 * `@kb/model`'s `query-node.ts`, read the same way by the server.
 */
export const DEFAULT_QUERY_EDN = "[:find ?id :where [?n :node/id ?id]]";
