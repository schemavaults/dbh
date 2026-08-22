// Extensionless relative import on purpose: tsc (moduleResolution "Bundler")
// accepts it, and validation must be able to import this chain too.
import { quoteIdentifier } from "./format";

export const EXAMPLE_TABLE_NAME = quoteIdentifier("fixture_examples");
