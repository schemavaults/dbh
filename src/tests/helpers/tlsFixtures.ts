// Generates throwaway TLS certificates and keys for the TLS tests at run time,
// so no private keys are committed to the repository. Certificates are X.509
// v3 with P-256 keys and ECDSA-SHA256 signatures, built with node:crypto and a
// minimal DER encoder (no openssl binary needed).

import crypto, { type KeyObject } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

// --- Minimal DER encoding (just what an X.509 certificate needs) ---

function der(tag: number, content: Buffer): Buffer {
  const length = content.length;
  if (length < 0x80) {
    return Buffer.concat([Buffer.from([tag, length]), content]);
  }
  const lengthBytes: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) {
    lengthBytes.unshift(n % 256);
  }
  return Buffer.concat([Buffer.from([tag, 0x80 | lengthBytes.length, ...lengthBytes]), content]);
}

const sequence = (...items: Buffer[]) => der(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => der(0x31, Buffer.concat(items));
const integer = (bytes: Buffer) => der(0x02, bytes);
const boolean = (value: boolean) => der(0x01, Buffer.from([value ? 0xff : 0x00]));
const octetString = (bytes: Buffer) => der(0x04, bytes);
const bitString = (bytes: Buffer) => der(0x03, Buffer.concat([Buffer.from([0]), bytes]));
const utf8String = (text: string) => der(0x0c, Buffer.from(text, "utf8"));
const explicit = (tagNumber: number, content: Buffer) => der(0xa0 | tagNumber, content);

function objectIdentifier(dotted: string): Buffer {
  const [first, second, ...rest] = dotted.split(".").map(Number);
  const bytes = [40 * first + second];
  for (const arc of rest) {
    const encoded = [arc % 128];
    for (let n = Math.floor(arc / 128); n > 0; n = Math.floor(n / 128)) {
      encoded.unshift(0x80 | n % 128);
    }
    bytes.push(...encoded);
  }
  return der(0x06, Buffer.from(bytes));
}

/** UTCTime before 2050, GeneralizedTime from then on (RFC 5280 4.1.2.5). */
function time(date: Date): Buffer {
  const digits = date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return date.getUTCFullYear() < 2050
    ? der(0x17, Buffer.from(`${digits.slice(2)}Z`, "ascii"))
    : der(0x18, Buffer.from(`${digits}Z`, "ascii"));
}

const OID = {
  commonName: "2.5.4.3",
  ecdsaWithSha256: "1.2.840.10045.4.3.2",
  subjectKeyIdentifier: "2.5.29.14",
  subjectAltName: "2.5.29.17",
  keyUsage: "2.5.29.15",
  basicConstraints: "2.5.29.19",
  authorityKeyIdentifier: "2.5.29.35",
  extendedKeyUsage: "2.5.29.37",
  clientAuth: "1.3.6.1.5.5.7.3.2",
};

const ECDSA_WITH_SHA256 = sequence(objectIdentifier(OID.ecdsaWithSha256));

const name = (commonName: string) =>
  sequence(set(sequence(objectIdentifier(OID.commonName), utf8String(commonName))));

// KeyUsage bits (DER BIT STRING: unused trailing bits, then the bits).
const KEY_USAGE_DIGITAL_SIGNATURE = der(0x03, Buffer.from([7, 0x80]));
const KEY_USAGE_CERT_AND_CRL_SIGN = der(0x03, Buffer.from([1, 0x06]));

const extension = (id: string, value: Buffer, critical = false) =>
  sequence(objectIdentifier(id), ...(critical ? [boolean(true)] : []), octetString(value));

const isIPv4 = (value: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value);

function subjectAltName(entries: readonly string[]): Buffer {
  return sequence(
    ...entries.map((entry) =>
      isIPv4(entry)
        ? der(0x87, Buffer.from(entry.split(".").map(Number))) // iPAddress
        : der(0x82, Buffer.from(entry, "ascii")), // dNSName
    ),
  );
}

function toPem(label: string, body: Buffer): string {
  const lines = body.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

// --- Certificates ---

interface Issuer {
  commonName: string;
  privateKey: KeyObject;
  keyId: Buffer;
}

interface CertificateOptions {
  commonName: string;
  /** Sign with this issuer; omit for a self-signed CA. */
  issuer?: Issuer;
  subjectAltNames?: readonly string[];
  clientAuth?: boolean;
}

interface GeneratedCertificate extends Issuer {
  cert: string;
  key: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function createCertificate(opts: CertificateOptions): GeneratedCertificate {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const keyId = crypto.createHash("sha1").update(spki).digest();
  const isCa = !opts.issuer;
  const issuer: Issuer = opts.issuer ?? { commonName: opts.commonName, privateKey, keyId };

  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, with no leading zero byte

  const now = Date.now();
  const extensions = [
    ...(isCa ? [extension(OID.basicConstraints, sequence(boolean(true)), true)] : []),
    extension(
      OID.keyUsage,
      isCa ? KEY_USAGE_CERT_AND_CRL_SIGN : KEY_USAGE_DIGITAL_SIGNATURE,
      true,
    ),
    extension(OID.subjectKeyIdentifier, octetString(keyId)),
    extension(OID.authorityKeyIdentifier, sequence(der(0x80, issuer.keyId))),
    ...(opts.subjectAltNames
      ? [extension(OID.subjectAltName, subjectAltName(opts.subjectAltNames))]
      : []),
    ...(opts.clientAuth
      ? [extension(OID.extendedKeyUsage, sequence(objectIdentifier(OID.clientAuth)))]
      : []),
  ];

  const tbsCertificate = sequence(
    explicit(0, integer(Buffer.from([2]))), // v3
    integer(serial),
    ECDSA_WITH_SHA256,
    name(issuer.commonName),
    sequence(time(new Date(now - DAY_MS)), time(new Date(now + 30 * DAY_MS))),
    name(opts.commonName),
    spki,
    explicit(3, sequence(...extensions)),
  );
  const signature = crypto.sign("sha256", tbsCertificate, issuer.privateKey);

  return {
    commonName: opts.commonName,
    privateKey,
    keyId,
    cert: toPem("CERTIFICATE", sequence(tbsCertificate, ECDSA_WITH_SHA256, bitString(signature))),
    key: toPem("PRIVATE KEY", privateKey.export({ type: "pkcs8", format: "der" })),
  };
}

// --- Fixture set ---

export const TLS_FIXTURE_FILES = [
  "ca.crt",
  "other-ca.crt",
  "server.crt",
  "server.key",
  "wrong-host.crt",
  "wrong-host.key",
  "client.crt",
  "client.key",
  "encrypted-client.key",
] as const;

export type TlsFixtureFile = (typeof TLS_FIXTURE_FILES)[number];

export interface TlsFixtures {
  /** Test certificate authority. */
  ca: string;
  /** An unrelated CA: verification must fail with it. */
  otherCa: string;
  /** Server certificate for localhost and 127.0.0.1, signed by `ca`. */
  server: { cert: string; key: string };
  /** Server certificate for another hostname, signed by `ca`. */
  wrongHost: { cert: string; key: string };
  /** Client certificate (CN=dbh_test_client), signed by `ca`. */
  client: { cert: string; key: string };
  /** `client.key` encrypted with the passphrase "test". */
  encryptedClientKey: string;
  /** Directory holding every fixture as a file named as in TLS_FIXTURE_FILES. */
  dir: string;
  path(file: TlsFixtureFile): string;
  read(file: TlsFixtureFile): string;
  /** Delete the fixture directory. */
  cleanup(): void;
}

/**
 * Generate a fresh set of TEST-ONLY certificates and keys, and write them to a
 * new temporary directory. Call `cleanup()` (e.g. in `afterAll`) when done.
 */
export function createTlsFixtures(): TlsFixtures {
  const ca = createCertificate({ commonName: "dbh-test-ca" });
  const otherCa = createCertificate({ commonName: "dbh-test-other-ca" });
  const server = createCertificate({
    commonName: "localhost",
    issuer: ca,
    subjectAltNames: ["localhost", "127.0.0.1"],
  });
  const wrongHost = createCertificate({
    commonName: "not-this-host.example",
    issuer: ca,
    subjectAltNames: ["not-this-host.example"],
  });
  const client = createCertificate({ commonName: "dbh_test_client", issuer: ca, clientAuth: true });
  const encryptedClientKey = client.privateKey.export({
    type: "pkcs8",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase: "test",
  }) as string;

  const contents: Record<TlsFixtureFile, string> = {
    "ca.crt": ca.cert,
    "other-ca.crt": otherCa.cert,
    "server.crt": server.cert,
    "server.key": server.key,
    "wrong-host.crt": wrongHost.cert,
    "wrong-host.key": wrongHost.key,
    "client.crt": client.cert,
    "client.key": client.key,
    "encrypted-client.key": encryptedClientKey,
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbh-tls-fixtures-"));
  for (const file of TLS_FIXTURE_FILES) {
    fs.writeFileSync(path.join(dir, file), contents[file], { mode: 0o600 });
  }

  return {
    ca: ca.cert,
    otherCa: otherCa.cert,
    server: { cert: server.cert, key: server.key },
    wrongHost: { cert: wrongHost.cert, key: wrongHost.key },
    client: { cert: client.cert, key: client.key },
    encryptedClientKey,
    dir,
    path: (file) => path.join(dir, file),
    read: (file) => contents[file],
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
