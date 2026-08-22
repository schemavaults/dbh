// Stand-in for a consumer's local sql module (kept dependency-free so the
// fixture can be imported by any runtime without a node_modules tree).
export function sql(
  strings: TemplateStringsArray,
  ..._values: unknown[]
): { execute: () => Promise<void> } {
  void strings;
  return { execute: async () => {} };
}

export default sql;
