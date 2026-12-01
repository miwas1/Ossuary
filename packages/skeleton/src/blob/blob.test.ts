// 03-skeleton-hardening Requirement 6: the blob module.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BlobError } from "../errors.ts";
import { checkKey, containerCredentials, createBlobStore, localBlobStore, s3BlobStore, signingKey, sigv4 } from "./index.ts";

describe("SigV4 (03 Requirement 6.4, D-106)", () => {
  it("reproduces AWS's published signing-key example", () => {
    // AWS General Reference, "Examples of how to derive a signing key for Signature Version 4".
    expect(signingKey("wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20150830", "us-east-1", "iam").toString("hex")).toBe("c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9");
  });

  it("reproduces AWS's S3 GET Object example signature", () => {
    // Amazon S3 API Reference, "Authenticating Requests: Using the Authorization Header", GET Object example.
    const auth = sigv4({
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: { range: "bytes=0-9", "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "x-amz-date": "20130524T000000Z" },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      amzDate: "20130524T000000Z",
      region: "us-east-1",
      service: "s3",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    });
    expect(auth).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });
});

describe("blob keys and the local store (03 Requirement 6.1, 6.2)", () => {
  it("refuses keys that could escape the store", () => {
    for (const bad of ["../x", "a/../../b", "/abs", "a//b", "a/./b", "", "x.type", "a\\b", "spaced key"]) expect(() => checkKey(bad), bad).toThrow(BlobError);
    expect(checkKey("receipts/2026/r-1.jpg")).toBe("receipts/2026/r-1.jpg");
  });

  it("round-trips bytes and content type, and returns null for a missing key", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-blob-"));
    const store = createBlobStore({ BLOB_DIR: dir });
    await store.put("w1/receipt.png", new Uint8Array([1, 2, 3]), "image/png");
    expect(await store.get("w1/receipt.png")).toEqual({ bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" });
    await store.delete("w1/receipt.png");
    expect(await store.get("w1/receipt.png")).toBeNull();
  });

  it("writes through a temporary file it renames into place, and leaves none behind", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-blob-"));
    const store = localBlobStore(dir);
    await Promise.all(Array.from({ length: 8 }, (_, i) => store.put("w1/same.bin", new Uint8Array(4_096).fill(i), "application/octet-stream")));
    const got = await store.get("w1/same.bin");
    // Whichever write landed last, the file is one whole write, never a mix.
    expect(new Set(got!.bytes).size).toBe(1);
    expect(got!.bytes).toHaveLength(4_096);
    expect(fs.readdirSync(path.join(dir, ".tmp"))).toEqual([]);
  });

  it("refuses a blob over the store's size limit, set in code or by BLOB_MAX_BYTES", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-blob-"));
    await expect(localBlobStore(dir, { maxBytes: 3 }).put("a", new Uint8Array(4), "x/y")).rejects.toThrow(/over the store's limit of 3/);
    await expect(createBlobStore({ BLOB_DIR: dir, BLOB_MAX_BYTES: "3" }).put("a", new Uint8Array(4), "x/y")).rejects.toThrow(BlobError);
    await createBlobStore({ BLOB_DIR: dir, BLOB_MAX_BYTES: "3" }).put("a", new Uint8Array(3), "x/y");
    expect(() => createBlobStore({ BLOB_MAX_BYTES: "lots" })).toThrow(/BLOB_MAX_BYTES/);
    expect(fs.existsSync(path.join(dir, "a"))).toBe(true);
  });

  it("names missing S3 variables without echoing any value", () => {
    const err = (() => {
      try {
        createBlobStore({ BLOB_DRIVER: "s3", S3_BUCKET: "b", S3_SECRET_ACCESS_KEY: "super-secret-value" });
      } catch (e) {
        return e as Error;
      }
    })();
    expect(err).toBeInstanceOf(BlobError);
    expect(err?.message).toContain("S3_REGION");
    expect(err?.message).toContain("S3_ACCESS_KEY_ID");
    expect(err?.message).not.toContain("super-secret-value");
    expect(() => createBlobStore({ BLOB_DRIVER: "ftp" })).toThrow(BlobError);
  });

  it("uses Amazon S3's virtual-hosted URL and an execution role's credentials when no endpoint or own keys are set (D-180)", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchStub = (async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), headers: init.headers as Record<string, string> });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const env = { BLOB_DRIVER: "s3", S3_BUCKET: "ossuary-exhume", AWS_REGION: "eu-west-1", AWS_ACCESS_KEY_ID: "ASIAROLE", AWS_SECRET_ACCESS_KEY: "role-secret", AWS_SESSION_TOKEN: "role-token" };
    await createBlobStore(env, { fetch: fetchStub }).put("quotes/a.pdf", new Uint8Array([1]), "application/pdf");
    expect(seen[0]!.url).toBe("https://ossuary-exhume.s3.eu-west-1.amazonaws.com/quotes/a.pdf");
    expect(seen[0]!.headers["x-amz-security-token"]).toBe("role-token");
    expect(seen[0]!.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=ASIAROLE\/\d{8}\/eu-west-1\/s3\/aws4_request, SignedHeaders=[^,]*x-amz-security-token/);
  });

  it("prefers S3_* keys over role credentials and stays path-style for a named endpoint", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchStub = (async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), headers: init.headers as Record<string, string> });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const env = { BLOB_DRIVER: "s3", S3_BUCKET: "bones", S3_ENDPOINT: "https://minio.example:9000/", S3_REGION: "auto", S3_ACCESS_KEY_ID: "OWNKEY", S3_SECRET_ACCESS_KEY: "own-secret", AWS_ACCESS_KEY_ID: "ASIAROLE", AWS_SECRET_ACCESS_KEY: "role-secret", AWS_SESSION_TOKEN: "role-token" };
    await createBlobStore(env, { fetch: fetchStub }).delete("a");
    expect(seen[0]!.url).toBe("https://minio.example:9000/bones/a");
    expect(seen[0]!.headers["x-amz-security-token"]).toBeUndefined();
    expect(seen[0]!.headers.authorization).toContain("Credential=OWNKEY/");
  });
});

describe("the S3 store (03 Requirement 6.3)", () => {
  it("sends signed path-style PUT, GET and DELETE requests", async () => {
    const objects = new Map<string, { body: Buffer; type: string }>();
    const seen: { method: string; url: string; auth: string }[] = [];
    const server = http.createServer((req, res) => {
      seen.push({ method: req.method!, url: req.url!, auth: String(req.headers.authorization) });
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        if (req.method === "PUT") objects.set(req.url!, { body: Buffer.concat(chunks), type: String(req.headers["content-type"]) });
        if (req.method === "DELETE") objects.delete(req.url!);
        const o = objects.get(req.url!);
        if (req.method === "GET" && !o) return void res.writeHead(404).end();
        res.writeHead(200, req.method === "GET" ? { "content-type": o!.type } : {}).end(req.method === "GET" ? o!.body : undefined);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const store = s3BlobStore({ bucket: "bones", endpoint: `http://127.0.0.1:${port}`, region: "auto", accessKeyId: "AKID", secretAccessKey: "secret" }, { now: () => new Date("2026-11-26T10:00:00Z") });
      await store.put("w1/a.pdf", new Uint8Array([9, 9]), "application/pdf");
      expect(await store.get("w1/a.pdf")).toEqual({ bytes: new Uint8Array([9, 9]), contentType: "application/pdf" });
      await store.delete("w1/a.pdf");
      expect(await store.get("w1/a.pdf")).toBeNull();
      expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["PUT /bones/w1/a.pdf", "GET /bones/w1/a.pdf", "DELETE /bones/w1/a.pdf", "GET /bones/w1/a.pdf"]);
      expect(seen.every((s) => s.auth.startsWith("AWS4-HMAC-SHA256 Credential=AKID/20261126/auto/s3/aws4_request"))).toBe(true);
    } finally {
      server.close();
    }
  });

  it("reads a 403 as missing only when it says NoSuchKey; any other 403 is an error", async () => {
    const answers: Record<string, string> = {
      "/bones/gone": "<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>",
      "/bones/denied": "<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>",
    };
    const fetchStub = (async (url: URL) => new Response(answers[url.pathname] ?? "", { status: 403 })) as unknown as typeof fetch;
    const store = s3BlobStore({ bucket: "bones", endpoint: "http://s3.invalid", region: "auto", accessKeyId: "AKID", secretAccessKey: "secret" }, { fetch: fetchStub, maxBytes: 2 });
    expect(await store.get("gone")).toBeNull();
    await expect(store.get("denied")).rejects.toThrow(/403 \(a missing key also answers 403 when the credentials lack s3:ListBucket\)/);
    await expect(store.put("big", new Uint8Array(3), "x/y")).rejects.toThrow(BlobError);
  });
});

describe("container credentials (D-180)", () => {
  it("signs with the execution role's credentials from the container endpoint, cached until 5 minutes before they expire", async () => {
    let clock = Date.parse("2026-12-01T10:00:00Z");
    const calls: { url: string; auth?: string }[] = [];
    let n = 0;
    const fetchStub = (async (url: URL | string, init: RequestInit) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      if (String(url).startsWith("http://127.0.0.1:9001/creds")) {
        calls.push({ url: String(url), ...(headers.authorization ? { auth: headers.authorization } : {}) });
        n++;
        return Response.json({ AccessKeyId: `ASIA${n}`, SecretAccessKey: `secret${n}`, Token: `token${n}`, Expiration: new Date(clock + 60 * 60_000).toISOString() });
      }
      return new Response(null, { status: 200, headers: { "x-auth": headers.authorization ?? "", "x-token": headers["x-amz-security-token"] ?? "" } });
    }) as unknown as typeof fetch;
    const env = { AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://127.0.0.1:9001/creds", AWS_CONTAINER_AUTHORIZATION_TOKEN: "container-token" };
    const creds = containerCredentials(env, { fetch: fetchStub, now: () => clock })!;
    expect(await creds()).toEqual({ accessKeyId: "ASIA1", secretAccessKey: "secret1", sessionToken: "token1" });
    clock += 50 * 60_000;
    expect((await creds()).accessKeyId).toBe("ASIA1");
    clock += 6 * 60_000;
    expect((await creds()).accessKeyId).toBe("ASIA2");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.auth).toBe("container-token");
    expect(containerCredentials({})).toBeUndefined();
  });

  it("is preferred to AWS_* variables, and S3_* keys are preferred to both", async () => {
    const seen: Record<string, string>[] = [];
    const fetchStub = (async (url: URL | string, init: RequestInit) => {
      if (String(url).includes("/creds")) return Response.json({ AccessKeyId: "ASIACONTAINER", SecretAccessKey: "s", Token: "t", Expiration: "2099-01-01T00:00:00Z" });
      seen.push(init.headers as Record<string, string>);
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const base = { BLOB_DRIVER: "s3", S3_BUCKET: "b", S3_REGION: "eu-west-2", AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://127.0.0.1:9001/creds", AWS_ACCESS_KEY_ID: "ASIAENV", AWS_SECRET_ACCESS_KEY: "e" };
    await createBlobStore(base, { fetch: fetchStub }).delete("k");
    expect(seen[0]!.authorization).toContain("Credential=ASIACONTAINER/");
    expect(seen[0]!["x-amz-security-token"]).toBe("t");
    await createBlobStore({ ...base, S3_ACCESS_KEY_ID: "OWN", S3_SECRET_ACCESS_KEY: "o" }, { fetch: fetchStub }).delete("k");
    expect(seen[1]!.authorization).toContain("Credential=OWN/");
  });

  it("names the endpoint's failure without echoing a token", async () => {
    const fetchStub = (async () => new Response("denied", { status: 403 })) as unknown as typeof fetch;
    const store = createBlobStore({ BLOB_DRIVER: "s3", S3_BUCKET: "b", S3_REGION: "eu-west-2", AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://127.0.0.1:9001/creds", AWS_CONTAINER_AUTHORIZATION_TOKEN: "very-secret-token" }, { fetch: fetchStub });
    const err = await store.get("k").catch((e: Error) => e);
    expect(err).toBeInstanceOf(BlobError);
    expect((err as Error).message).toMatch(/container credentials endpoint answered 403/);
    expect((err as Error).message).not.toContain("very-secret-token");
  });
});
