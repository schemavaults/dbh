export function sql(
  strings: TemplateStringsArray,
  ..._values: unknown[]
): { execute: () => Promise<void> } {
  void strings;
  return { execute: async () => {} };
}
