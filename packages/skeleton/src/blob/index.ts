// The blob module (plan §6, D-106): one interface over local disk, S3-compatible storage and a Cloudflare
// Worker's R2 binding (D-173), chosen by BLOB_DRIVER. The S3 adapter signs requests with AWS Signature
// Version 4 over plain fetch, so S3, R2 and MinIO all work without a vendor SDK: virtual-hosted requests to
// Amazon S3 when S3_ENDPOINT is empty, path-style to any endpoint you name. On AWS it can use an execution
// role's temporary credentials (D-180). Errors name a missing variable, never its value.
import { createHash, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { BlobError } from "../errors.ts";
import { binding } from "../runtime/platform.ts";

export interface BlobStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
}

const KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,511}$/;

export interface BlobStoreOptions {
  /** The largest blob `put` accepts, in bytes; no limit when omitted. BLOB_MAX_BYTES sets it from the environment. */
  maxBytes?: number;
}

function checkSize(bytes: Uint8Array, maxBytes: number | undefined): void {
  if (maxBytes !== undefined && bytes.byteLength > maxBytes) throw new BlobError(`blob is ${bytes.byteLength} bytes, over the store's limit of ${maxBytes}`);
}

/** Keys are relative paths without `..`, `.` or empty segments, so they can't escape the store. */
export function checkKey(key: string): string {
  if (!KEY.test(key) || key.split("/").some((seg) => seg === "" || seg === "." || seg === "..") || key.endsWith(".type")) {
    throw new BlobError(`blob key "${key.slice(0, 80)}" is not allowed (letters, digits, . _ - and / only, no empty, . or .. segments)`);
  }
  return key;
}

export function localBlobStore(dir: string, opts: BlobStoreOptions = {}): BlobStore {
  const root = path.resolve(dir);
  // Partly written files live here until they are renamed into place. No key can start with ".".
  const tmp = path.join(root, ".tmp");
  const file = (key: string) => {
    const f = path.resolve(root, checkKey(key));
    if (!f.startsWith(root + path.sep)) throw new BlobError(`blob key "${key}" escapes the store`);
    return f;
  };
  /** Write to a temporary file, then rename it over the target: a reader sees the old file or the new one, never half of one. */
  const writeAtomic = async (target: string, data: Uint8Array | string) => {
    const t = path.join(tmp, randomBytes(12).toString("hex"));
    try {
      await fs.writeFile(t, data);
      await fs.rename(t, target);
    } catch (err) {
      await fs.rm(t, { force: true }).catch(() => undefined);
      throw err;
    }
  };
  return {
    async put(key, bytes, contentType) {
      const f = file(key);
      checkSize(bytes, opts.maxBytes);
      await Promise.all([fs.mkdir(path.dirname(f), { recursive: true }), fs.mkdir(tmp, { recursive: true })]);
      // The type goes first, so a reader that finds the bytes finds their type too.
      await writeAtomic(`${f}.type`, contentType);
      await writeAtomic(f, bytes);
    },
    async get(key) {
      const f = file(key);
      try {
        const [bytes, type] = await Promise.all([fs.readFile(f), fs.readFile(`${f}.type`, "utf8").catch(() => "application/octet-stream")]);
        return { bytes: new Uint8Array(bytes), contentType: type };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw new BlobError(`blob read failed (${(err as NodeJS.ErrnoException).code ?? "error"})`);
      }
    },
    async delete(key) {
      const f = file(key);
      await fs.rm(f, { force: true });
      await fs.rm(`${f}.type`, { force: true });
    },
  };
}

export interface SigV4Input {
  method: string;
  url: URL;
  /** Lower-case names; `host` is added from the URL. */
  headers: Record<string, string>;
  payloadHash: string;
  /** e.g. 20261126T101500Z */
  amzDate: string;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** Pure: the SigV4 signing key for a date (YYYYMMDD), region and service. */
export function signingKey(secret: string, date: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), "aws4_request");
}

const encodeSegment = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Pure: the Authorization header for one request (AWS Signature Version 4). */
export function sigv4(i: SigV4Input): string {
  const date = i.amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...i.headers, host: i.url.host };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonicalHeaders = names.map((h) => `${h}:${String(headers[h]).trim().replace(/\s+/g, " ")}\n`).join("");
  const signed = names.join(";");
  const uri = i.url.pathname.split("/").map((seg) => encodeSegment(decodeURIComponent(seg))).join("/");
  const query = [...i.url.searchParams.entries()]
    .map(([k, v]) => [encodeSegment(k), encodeSegment(v)])
    .sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonical = [i.method.toUpperCase(), uri, query, canonicalHeaders, signed, i.payloadHash].join("\n");
  const scope = `${date}/${i.region}/${i.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", i.amzDate, scope, sha256(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(i.secretAccessKey, date, i.region, i.service)).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
}

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** Temporary credentials (an execution role's) also carry a session token, sent as x-amz-security-token. */
  sessionToken?: string;
}

export type S3Config = {
  bucket: string;
  /** Path-style base URL (`https://minio.example:9000`); omit for Amazon S3's virtual-hosted URLs in `region`. */
  endpoint?: string;
  region: string;
} & (S3Credentials | { credentials: () => Promise<S3Credentials> });

/** Refresh temporary credentials this long before they expire. */
const REFRESH_BEFORE_MS = 5 * 60_000;

/**
 * An execution role's temporary credentials from the container credentials endpoint
 * (AWS_CONTAINER_CREDENTIALS_FULL_URI or _RELATIVE_URI, with AWS_CONTAINER_AUTHORIZATION_TOKEN or _TOKEN_FILE),
 * the way AWS SDKs read them in long-lived AWS runtimes. Cached, and fetched again 5 minutes before they expire,
 * so a server that runs for hours never signs with expired keys (D-180). Undefined when no endpoint is set.
 */
export function containerCredentials(env: NodeJS.ProcessEnv, opts: { fetch?: typeof fetch; now?: () => number } = {}): (() => Promise<S3Credentials>) | undefined {
  const url = env.AWS_CONTAINER_CREDENTIALS_FULL_URI || (env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI ? `http://169.254.170.2${env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI}` : undefined);
  if (!url) return undefined;
  const f = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  let cached: { creds: S3Credentials; refreshAt: number } | undefined;
  let pending: Promise<S3Credentials> | undefined;
  async function load(): Promise<S3Credentials> {
    // The token file can rotate, so it is read on every refresh.
    const token = env.AWS_CONTAINER_AUTHORIZATION_TOKEN || (env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE ? (await fs.readFile(env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE, "utf8")).trim() : undefined);
    let r: Response;
    try {
      r = await f(url!, { headers: token ? { authorization: token } : {} });
    } catch (err) {
      throw new BlobError(`S3 credentials: the container credentials endpoint failed (${err instanceof Error ? err.name : "network error"})`);
    }
    if (!r.ok) throw new BlobError(`S3 credentials: the container credentials endpoint answered ${r.status}`);
    const body = (await r.json().catch(() => ({}))) as { AccessKeyId?: string; SecretAccessKey?: string; Token?: string; Expiration?: string };
    if (!body.AccessKeyId || !body.SecretAccessKey) throw new BlobError("S3 credentials: the container credentials endpoint sent no keys");
    const expires = body.Expiration ? Date.parse(body.Expiration) : NaN;
    const creds = { accessKeyId: body.AccessKeyId, secretAccessKey: body.SecretAccessKey, ...(body.Token ? { sessionToken: body.Token } : {}) };
    cached = { creds, refreshAt: Number.isFinite(expires) ? expires - REFRESH_BEFORE_MS : now() + REFRESH_BEFORE_MS };
    return creds;
  }
  return async () => {
    if (cached && now() < cached.refreshAt) return cached.creds;
    pending ??= load().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}

export function s3BlobStore(cfg: S3Config, opts: BlobStoreOptions & { fetch?: typeof fetch; now?: () => Date } = {}): BlobStore {
  const f = opts.fetch ?? fetch;
  const now = opts.now ?? (() => new Date());
  // Path-style for a named endpoint (R2, MinIO); Amazon S3 itself is addressed virtual-hosted style.
  const base = cfg.endpoint ? `${cfg.endpoint.replace(/\/+$/, "")}/${encodeSegment(cfg.bucket)}` : `https://${cfg.bucket}.s3.${cfg.region}.amazonaws.com`;
  async function send(method: string, key: string, body?: Uint8Array, contentType?: string): Promise<Response> {
    const url = new URL(`${base}/${checkKey(key).split("/").map(encodeSegment).join("/")}`);
    const creds = "credentials" in cfg ? await cfg.credentials() : cfg;
    const amzDate = now().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const payloadHash = sha256(body ?? "");
    const headers: Record<string, string> = {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...(creds.sessionToken ? { "x-amz-security-token": creds.sessionToken } : {}),
      ...(contentType ? { "content-type": contentType } : {}),
    };
    const authorization = sigv4({ method, url, headers, payloadHash, amzDate, region: cfg.region, service: "s3", accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey });
    try {
      return await f(url, { method, headers: { ...headers, authorization }, ...(body ? { body: body as unknown as BodyInit } : {}) });
    } catch (err) {
      throw new BlobError(`S3 ${method} failed (${err instanceof Error ? err.name : "network error"})`);
    }
  }
  return {
    async put(key, bytes, contentType) {
      checkSize(bytes, opts.maxBytes);
      const r = await send("PUT", key, bytes, contentType);
      if (!r.ok) throw new BlobError(`S3 PUT answered ${r.status}`);
    },
    async get(key) {
      const r = await send("GET", key);
      if (r.status === 404) return null;
      // S3 answers a missing key with 403 AccessDenied, not 404, when the credentials lack s3:ListBucket.
      // That 403 can't be told apart from a real permission failure, so only an explicit NoSuchKey reads
      // as missing; grant ListBucket on the bucket for 404s.
      if (r.status === 403) {
        const text = (await r.text().catch(() => "")).slice(0, 2_000);
        if (/<Code>\s*NoSuchKey\s*<\/Code>/.test(text)) return null;
        throw new BlobError("S3 GET answered 403 (a missing key also answers 403 when the credentials lack s3:ListBucket)");
      }
      if (!r.ok) throw new BlobError(`S3 GET answered ${r.status}`);
      return { bytes: new Uint8Array(await r.arrayBuffer()), contentType: r.headers.get("content-type") ?? "application/octet-stream" };
    },
    async delete(key) {
      const r = await send("DELETE", key);
      if (!r.ok && r.status !== 404) throw new BlobError(`S3 DELETE answered ${r.status}`);
    },
  };
}

/** The part of a Worker's R2 bucket binding the store uses. */
export interface R2BucketLike {
  put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; httpMetadata?: { contentType?: string } } | null>;
  delete(key: string): Promise<void>;
}

/**
 * A store on a Worker's R2 binding. The bucket is looked up on each call, because a Worker's bindings arrive
 * with each request or cron run (runtime/platform.ts), not when the module loads.
 */
export function r2BlobStore(bucket: () => R2BucketLike | undefined, opts: BlobStoreOptions & { name?: string } = {}): BlobStore {
  const need = () => {
    const b = bucket();
    if (!b) throw new BlobError(`BLOB_DRIVER=r2 needs the R2 binding ${opts.name ?? "BLOBS"}, which only a Worker has`);
    return b;
  };
  return {
    async put(key, bytes, contentType) {
      checkSize(bytes, opts.maxBytes);
      await need().put(checkKey(key), bytes, { httpMetadata: { contentType } });
    },
    async get(key) {
      const obj = await need().get(checkKey(key));
      if (!obj) return null;
      return { bytes: new Uint8Array(await obj.arrayBuffer()), contentType: obj.httpMetadata?.contentType ?? "application/octet-stream" };
    },
    async delete(key) {
      await need().delete(checkKey(key));
    },
  };
}

/** The store the environment asks for: BLOB_DRIVER=local (default, BLOB_DIR or .blobs/), s3, or r2 (a Worker's binding, BLOB_R2_BINDING or BLOBS). */
export function createBlobStore(env: NodeJS.ProcessEnv = process.env, opts: BlobStoreOptions & { fetch?: typeof fetch } = {}): BlobStore {
  const driver = env.BLOB_DRIVER || "local";
  const fromEnv = env.BLOB_MAX_BYTES ? Number(env.BLOB_MAX_BYTES) : undefined;
  if (fromEnv !== undefined && !(Number.isInteger(fromEnv) && fromEnv > 0)) throw new BlobError("BLOB_MAX_BYTES must be a whole number of bytes above 0");
  const maxBytes = opts.maxBytes ?? fromEnv;
  const limit = maxBytes === undefined ? {} : { maxBytes };
  if (driver === "local") return localBlobStore(env.BLOB_DIR || ".blobs", limit);
  if (driver === "r2") {
    const name = env.BLOB_R2_BINDING || "BLOBS";
    return r2BlobStore(() => binding<R2BucketLike>(name), { ...limit, name });
  }
  if (driver !== "s3") throw new BlobError(`BLOB_DRIVER must be local, s3 or r2, not "${driver.slice(0, 20)}"`);
  // Keys, in order: S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (an IAM user scoped to the bucket, or R2's keys);
  // the execution role's credentials from the container credentials endpoint, refreshed before they expire;
  // or the AWS_* variables an AWS runtime sets for its execution role, session token included.
  const own = Boolean(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);
  const container = own ? undefined : containerCredentials(env, opts.fetch ? { fetch: opts.fetch } : {});
  const role = !own && !container && Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY);
  const region = env.S3_REGION || env.AWS_REGION;
  const missing = [
    ...(env.S3_BUCKET ? [] : ["S3_BUCKET"]),
    ...(region ? [] : ["S3_REGION"]),
    ...(own || container || role ? [] : ["S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (or an execution role's credentials)"]),
  ];
  if (missing.length) throw new BlobError(`BLOB_DRIVER=s3 needs ${missing.join(", ")}`);
  return s3BlobStore(
    {
      bucket: env.S3_BUCKET!,
      region: region!,
      ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
      ...(own
        ? { accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY! }
        : container
          ? { credentials: container }
          : { accessKeyId: env.AWS_ACCESS_KEY_ID!, secretAccessKey: env.AWS_SECRET_ACCESS_KEY!, ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}) }),
    },
    { ...opts, ...limit },
  );
}
