// What other armory screens may reuse from the Library without reading it again (0.23.3, C1): the source of skills and
// roles (bindings.json or the node mappings) of the last library view this page read. The old Skills screen asks it
// first and reads the library view only when this page has not read one yet.
let source: { value: 'bindings' | 'mappings' | null } | null = null;

export const rememberLibrarySource = (s: 'bindings' | 'mappings' | null | undefined) => { source = { value: s ?? null }; };
/** The remembered source, or undefined when no library view was read on this page yet. */
export const knownLibrarySource = (): 'bindings' | 'mappings' | null | undefined => source ? source.value : undefined;
