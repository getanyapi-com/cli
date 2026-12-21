import type { CatalogApi } from './types.js';

/**
 * What `anyapi describe` prints unless asked for everything: enough to build an
 * input and to know what comes back. The whole definition is longer than an
 * agent's shell tool shows for most APIs, so the output schema is reduced to its
 * field paths, written the way --jq addresses them, and the detail of each source
 * is left to --full.
 */
export function shortDefinition(api: CatalogApi): Record<string, unknown> {
  return {
    ...api,
    lanes: undefined,
    outputSchema: undefined,
    outputFields: fieldPaths(api.outputSchema),
  };
}

interface SchemaNode {
  type?: unknown;
  oneOf?: unknown[];
  anyOf?: unknown[];
  items?: unknown;
  properties?: Record<string, unknown>;
}

function fieldPaths(schema: unknown, path = ''): string[] {
  const node = (schema ?? {}) as SchemaNode;
  const branches = [...(node.oneOf ?? []), ...(node.anyOf ?? [])];
  if (branches.length > 0) {
    return [...new Set(branches.flatMap((branch) => fieldPaths(branch, path)))];
  }
  if (node.items) return fieldPaths(node.items, `${path}[]`);
  if (node.properties) {
    return Object.entries(node.properties).flatMap(([name, child]) =>
      fieldPaths(child, path ? `${path}.${name}` : name));
  }
  return path === '' || node.type === 'null' ? [] : [path];
}
