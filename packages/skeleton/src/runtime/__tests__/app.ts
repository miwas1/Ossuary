// Test helper: a small EXT app with a streaming model step and a reversible `keep` action, for the
// runtime tests. Under A1 the action waits for approval; under A2 it runs with undo.
import { z } from "zod";
import { createFakeProvider, fakeModelRegister } from "../../gateway/fake.ts";
import { defineApp } from "../../harness/define-app.ts";
import { pipeline } from "../../harness/pipeline.ts";
import type { Step } from "../../harness/types.ts";
import { tempApp } from "../../harness/__tests__/helpers.ts";

export const kept = new Map<string, string>();
export const InputSchema = z.object({ topic: z.string().min(1).max(200) });

const write: Step<{ topic: string }, string> = {
  name: "write",
  kind: "model",
  async run(input, ctx) {
    let text = "";
    for await (const item of ctx.gateway.stream({ system: "write", turn: [{ role: "user", content: input.topic }] })) if (item.type === "done") text = item.text;
    return text;
  },
};
const keep: Step<string, { id: string }> = {
  name: "keep",
  kind: "action",
  reversible: true,
  propose: (text) => ({ name: "keep", summary: `keep "${text}"`, reversible: true, preview: { text } }),
  async run(text, ctx) {
    kept.set(ctx.taskId, text);
    return { id: ctx.taskId };
  },
  async undo(out) {
    kept.delete(out.id);
  },
};

let n = 0;
export function webApp(opts: { code?: string; limits?: Record<string, number>; undo?: boolean } = {}) {
  const dir = tempApp({ id: `web-${process.pid}-${++n}`, code: opts.code ?? "EXT-A1-R1", routing: { write: { tier: "small", effort: "low" } }, ...(opts.limits ? { limits: opts.limits } : {}) });
  const action = opts.undo === false ? { ...keep, reversible: false, undo: undefined } : keep;
  return defineApp({ dir, pattern: pipeline([write, action as Step<string, { id: string }>]), models: fakeModelRegister() });
}

export const echoProvider = () => createFakeProvider((req) => ({ kind: "ok", text: `about ${(req.segments.at(-1)!.parts[0] as { text: string }).text}` }));

/** A browser: keeps its workspace cookie between requests. */
export function browser(handle: (req: Request) => Promise<Response>) {
  let cookie = "";
  return {
    cookies: () => cookie,
    async request(method: string, path: string, body?: unknown): Promise<Response> {
      const res = await handle(
        new Request(`http://localhost${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      );
      const set = res.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0]!;
      return res;
    },
    async json<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
      const res = await this.request(method, path, body);
      return { status: res.status, body: (await res.json()) as T };
    },
  };
}
