import { DatabaseTlsConfigurationError } from "@/errors/DatabaseTlsConfigurationError";
import type { PostgresTlsPemSource } from "@/types/PostgresTlsConfig";
import maybeStripQuotes from "@/utils/maybeStripQuotes";

export type PemKind = "certificate" | "private-key";

export interface LoadedPem {
  /** The PEM block(s) found, newline-terminated. */
  pem: string;
  /** Number of PEM blocks found. */
  count: number;
}

const PEM_MARKER = "-----BEGIN ";
const PEM_BLOCK = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
const BASE64_TEXT = /^[A-Za-z0-9+/=_\-\s]+$/;
const PATH_LIKE = /^(?:~|\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])|\.(?:pem|crt|cer|key)$/i;

interface MinimalFs {
  readFileSync(path: string, encoding: "utf8"): string;
}

/**
 * Get `fs` without a static import, so that bundles for runtimes without a
 * filesystem (edge/serverless) still load: only reading a certificate from a
 * file needs it. `process.getBuiltinModule` exists in Bun and Node >= 20.16.
 */
function getFs(): MinimalFs | undefined {
  const proc = (globalThis as { process?: { getBuiltinModule?: unknown } })
    .process;
  if (typeof proc?.getBuiltinModule !== "function") {
    return undefined;
  }
  try {
    return (proc.getBuiltinModule as (id: string) => MinimalFs | undefined)(
      "node:fs",
    );
  } catch {
    return undefined;
  }
}

/** Describe a value in an error message without leaking secret material. */
function describeValue(value: string): string {
  return PATH_LIKE.test(value) && !/\s/.test(value)
    ? `'${value}'`
    : `(value of ${value.length} characters not shown)`;
}

function decodeBase64Pem(value: string): string | undefined {
  if (!BASE64_TEXT.test(value)) {
    return undefined;
  }
  try {
    const decoded = atob(
      value.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/"),
    );
    return decoded.includes(PEM_MARKER) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function readPemFile(value: string, setting: string): string {
  const fs = getFs();
  if (!fs) {
    throw new DatabaseTlsConfigurationError(
      `${setting} is not PEM-encoded data, and this runtime has no filesystem access to read it as a file path ${describeValue(value)}. ` +
        "Provide the PEM contents (or base64-encoded PEM contents) instead.",
      setting,
    );
  }
  let contents: string;
  try {
    contents = fs.readFileSync(value, "utf8");
  } catch (error) {
    const reason =
      error && typeof error === "object" && "code" in error
        ? ` (${String((error as { code: unknown }).code)})`
        : "";
    throw new DatabaseTlsConfigurationError(
      `${setting} is neither PEM-encoded data, base64-encoded PEM data, nor a readable file path: ${describeValue(value)}${reason}.`,
      setting,
    );
  }
  if (!contents.includes(PEM_MARKER)) {
    throw new DatabaseTlsConfigurationError(
      `${setting} points to ${describeValue(value)}, which is not a PEM file. ` +
        "DER-encoded files can be converted with e.g. `openssl x509 -inform der -in cert.der -out cert.pem`.",
      setting,
    );
  }
  return contents;
}

function sourceToPemText(source: PostgresTlsPemSource, setting: string): string {
  if (source instanceof Uint8Array) {
    const text = new TextDecoder().decode(source);
    if (!text.includes(PEM_MARKER)) {
      throw new DatabaseTlsConfigurationError(
        `${setting} does not contain PEM-encoded data.`,
        setting,
      );
    }
    return text;
  }
  if (typeof source !== "string") {
    throw new DatabaseTlsConfigurationError(
      `${setting} must be a string or Uint8Array, received '${typeof source}'.`,
      setting,
    );
  }
  const value = maybeStripQuotes(source) ?? "";
  if (value.length === 0) {
    throw new DatabaseTlsConfigurationError(`${setting} is empty.`, setting);
  }
  if (value.includes(PEM_MARKER)) {
    // Inline PEM, possibly with newlines escaped to fit a single-line env var
    return value.replace(/\\r\\n|\\n/g, "\n");
  }
  return decodeBase64Pem(value) ?? readPemFile(value, setting);
}

interface PemBlock {
  label: string;
  body: string;
}

/**
 * Find every PEM block, tolerating whitespace mangled by env var tooling
 * (e.g. newlines replaced by spaces), and re-emit it in canonical form.
 */
function parsePemBlocks(text: string): PemBlock[] {
  return Array.from(text.matchAll(PEM_BLOCK), ([, label, body]) => ({
    label,
    body: body.trim(),
  }));
}

function canonicalPem({ label, body }: PemBlock, setting: string): string {
  const base64 = body.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new DatabaseTlsConfigurationError(
      `${setting} contains a malformed PEM '${label}' block.`,
      setting,
    );
  }
  const lines = base64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

/**
 * Load a certificate or private key from PEM text, base64-encoded PEM text, a
 * path to a PEM file, or the bytes of a PEM file, and check that it contains
 * what `kind` calls for.
 *
 * @param setting - Name of the setting being loaded, for error messages.
 * @throws DatabaseTlsConfigurationError when the source cannot be read or
 *   holds no certificate/key, or the key is encrypted.
 */
export function loadPemSource(
  source: PostgresTlsPemSource,
  kind: PemKind,
  setting: string,
): LoadedPem {
  const blocks = parsePemBlocks(sourceToPemText(source, setting));

  if (kind === "certificate") {
    const certificates = blocks.filter((b) => b.label === "CERTIFICATE");
    if (certificates.length === 0) {
      throw new DatabaseTlsConfigurationError(
        `${setting} does not contain a PEM certificate ('-----BEGIN CERTIFICATE-----').`,
        setting,
      );
    }
    return {
      pem: certificates.map((b) => canonicalPem(b, setting)).join(""),
      count: certificates.length,
    };
  }

  const key = blocks.find((b) => b.label.endsWith("PRIVATE KEY"));
  if (!key) {
    throw new DatabaseTlsConfigurationError(
      `${setting} does not contain a PEM private key ('-----BEGIN PRIVATE KEY-----').`,
      setting,
    );
  }
  if (key.label.startsWith("ENCRYPTED") || /Proc-Type:\s*4,ENCRYPTED/.test(key.body)) {
    throw new DatabaseTlsConfigurationError(
      `${setting} is an encrypted private key, which is not supported. ` +
        "Decrypt it first, e.g. `openssl pkey -in encrypted.key -out client.key`.",
      setting,
    );
  }
  return { pem: canonicalPem(key, setting), count: 1 };
}

export default loadPemSource;
