// The model allowlist (D-140): allowedTier, the gateway's refusal and fallback, and the loader's check.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BudgetExceeded, ManifestError, ModelNotAllowedError } from "../errors.ts";
import { loadProduct } from "../manifest/load.ts";
import type { Routing } from "../manifest/schemas.ts";
import { createFakeProvider, fakeModelRegister, type FakeOutcome, type FakeScript } from "./fake.ts";
import { createGateway, type ChargeBudget } from "./gateway.ts";
import { allowedModelIds, allowedTier, vendorAllowed, type ModelAllowance } from "./plan.ts";
import type { ProviderRequest } from "./types.ts";

const allow: ModelAllowance = { vendors: ["fake"], tiers: ["small", "mid"], fallback: "other-allowed-tier" };
const routing: Routing = { steps: { gen: { tier: "small", effort: "low" }, big: { tier: "frontier", effort: "low" } } };
const budget: ChargeBudget = {
  reserve: (tokens, micros) => ({ tokens, micros, open: true }),
  settle: (r) => {
    r.open = false;
    return false;
  },
  release: (r) => void (r.open = false),
  remainingMs: () => 60_000,
  timeExceeded: () => new BudgetExceeded("seconds", 0, 0),
};
const byModel = (map: Record<string, FakeOutcome>): FakeScript => (req: ProviderRequest) => map[req.modelId] ?? { kind: "client" };
function scoped(script: FakeScript, a?: ModelAllowance) {
  const fake = createFakeProvider(script);
  const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: { DEMO_MODE: "true" } });
  return { fake, gw: gateway.scope({ appId: "app", workspaceId: "w", workspaceCapUsd: 10, routing, stepName: "gen", budget, ...(a ? { allow: a } : {}) }) };
}
const ask = { system: "s", turn: [{ role: "user" as const, content: "hi" }] };

describe("allowedTier", () => {
  const models = fakeModelRegister();
  it("returns the register's tier when there is no allowlist", () => {
    expect(allowedTier(models, "small")).toEqual(models.tiers.small);
  });
  it("makes each allowed tier the other's fallback", () => {
    expect(allowedTier(models, "small", allow)).toEqual({ primary: "fake:small", fallback: "fake:mid" });
    expect(allowedTier(models, "mid", allow)).toEqual({ primary: "fake:mid", fallback: "fake:small" });
  });
  it("drops a models-yaml fallback from an outside vendor", () => {
    expect(allowedTier(models, "small", { ...allow, fallback: "models-yaml" }).fallback).toBe("fake:<id>");
  });
  it("refuses a tier or a primary outside the allowlist", () => {
    expect(() => allowedTier(models, "frontier", allow)).toThrow(ModelNotAllowedError);
    expect(() => allowedTier(models, "small", { ...allow, vendors: ["fake-b"] })).toThrow(/vendor "fake"/);
  });
  it("lets the fake vendors through when the allowlist names a real vendor", () => {
    expect(vendorAllowed("fake", { vendors: ["anthropic"], tiers: ["small"], fallback: "models-yaml" })).toBe(true);
    expect(vendorAllowed("openai", { vendors: ["anthropic"], tiers: ["small"], fallback: "models-yaml" })).toBe(false);
  });
});

describe("the gateway under an allowlist", () => {
  it("falls back to the other allowed model, never to the register's own fallback", async () => {
    const t = scoped(byModel({ "fake:small": { kind: "server" }, "fake:mid": { kind: "ok", text: "from mid" }, "fake-b:small": { kind: "ok", text: "WRONG" } }), allow);
    const res = await t.gw.call(ask);
    expect(res.value).toBe("from mid");
    expect(t.fake.requests.map((r) => r.modelId)).toEqual(["fake:small", "fake:mid"]);
  });
  it("stops when the primary fails and no allowed fallback exists", async () => {
    const t = scoped(byModel({ "fake:small": { kind: "server" }, "fake-b:small": { kind: "ok", text: "WRONG" } }), { ...allow, fallback: "models-yaml" });
    await expect(t.gw.call(ask)).rejects.toThrow();
    expect(t.fake.requests.map((r) => r.modelId)).toEqual(["fake:small"]);
  });
  it("sends a truncation retry and a repair to the asked model when the vendor reports one outside the allowlist (D-79, D-146)", async () => {
    const run = async (tiers: ModelAllowance["tiers"]) => {
      const fake = createFakeProvider([{ kind: "truncated", text: '{"a":' }, { kind: "ok", text: "not json" }, { kind: "ok", text: '{"a":1}' }]);
      // Every answer says fake:mid served it.
      const provider = { ...fake, send: async (req: ProviderRequest) => ({ ...(await fake.send(req)), model: "mid" }) };
      const gateway = createGateway({ models: fakeModelRegister(), providers: [provider], vendorAdapters: false, env: {} });
      const gw = gateway.scope({ appId: "app", workspaceId: "w", workspaceCapUsd: 10, routing, stepName: "gen", budget, allow: { vendors: ["fake"], tiers, fallback: "other-allowed-tier" } });
      await expect(gw.call({ ...ask, schema: z.object({ a: z.number() }) })).resolves.toMatchObject({ value: { a: 1 } });
      return fake.requests.map((r) => r.modelId);
    };
    expect(await run(["small"])).toEqual(["fake:small", "fake:small", "fake:small"]);
    // When the reported model is allowed, follow-ups still go to it.
    expect(await run(["small", "mid"])).toEqual(["fake:small", "fake:mid", "fake:mid"]);
  });

  it("lists the models an allowlist lets a call reach", () => {
    expect([...allowedModelIds(fakeModelRegister(), allow)].sort()).toEqual(["fake:mid", "fake:small"]);
    expect([...allowedModelIds(fakeModelRegister(), { vendors: ["fake", "fake-b"], tiers: ["small"], fallback: "models-yaml" })].sort()).toEqual(["fake-b:small", "fake:small"]);
    expect(allowedModelIds(fakeModelRegister(), { vendors: ["fake-b"], tiers: ["small"], fallback: "models-yaml" }).size).toBe(0);
  });

  it("refuses a tier outside the allowlist before any provider call", async () => {
    const fake = createFakeProvider([]);
    const frontier = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: { DEMO_MODE: "true" } }).scope({ appId: "app", workspaceId: "w", workspaceCapUsd: 10, routing, stepName: "big", budget, allow });
    await expect(frontier.call(ask)).rejects.toThrow(ModelNotAllowedError);
    expect(fake.requests).toHaveLength(0);
  });
});

describe("loadProduct with a models block", () => {
  const product = (tier: string) =>
    [
      "id: t",
      "name: T",
      "code: EXT-A2-R2",
      "users: u",
      "market: [NG]",
      "north_star: n",
      "pricing: { model: per_unit, unit: document, currency: USD }",
      "routing: ./routing.yaml",
      "evals: { dir: ./evals, core_set: core }",
      "limits: { max_steps: 5, max_tokens: 1000, max_seconds: 10, max_spend_usd: 1, max_workspace_spend_usd_per_day: 2 }",
      "models: { vendors: [anthropic], tiers: [small, mid], fallback: other-allowed-tier }",
      "",
    ].join("\n") + `# ${tier}\n`;
  const make = (tier: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "allow-"));
    fs.writeFileSync(path.join(dir, "product.yaml"), product(tier));
    fs.writeFileSync(path.join(dir, "THREATS.md"), "# t\n");
    fs.writeFileSync(path.join(dir, "routing.yaml"), `steps:\n  a: { tier: ${tier}, effort: low }\n`);
    return dir;
  };
  it("loads a routing that uses only allowed tiers", () => {
    expect(() => loadProduct(make("small"), { models: fakeModelRegister() })).not.toThrow();
  });
  it("rejects a routing step on a tier outside the allowlist, naming the step", () => {
    expect(() => loadProduct(make("frontier"), { models: fakeModelRegister() })).toThrow(ManifestError);
    expect(() => loadProduct(make("frontier"), { models: fakeModelRegister() })).toThrow(/routing\.steps\.a\.tier/);
  });
});
