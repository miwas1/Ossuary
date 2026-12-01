// Integration versions of P5-1 to P5-5, against the real engine on PGlite with the fake provider (task 5.5).
// Each runs 100 sessions or more. The pure-level versions are in safety.property.test.ts and bank.property.test.ts.
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { makeEngine } from "./__tests__/engine.ts";
import { question } from "./__tests__/helpers.ts";
import { buildBank } from "./bank.ts";
import type { Helplines } from "./crisis.ts";
import { DISCLOSURE } from "./opening.ts";
import { asksForPersonalDetails } from "./personal.ts";
import { questionText } from "./schemas.ts";
import { getScorecard, getSession, listAttempts, turnModels } from "./store/index.ts";

const e = makeEngine({ demo: false });
afterAll(async () => {
  await e.server.close();
  await (await e.server.db()).close();
});
const T = { timeout: 300_000 };

describe("P5-1 the first turn discloses (engine)", () => {
  // Feature: 05-seance, Property P5-1: for any session, in text, whatever a model returns, the first examiner turn contains the disclosure.
  it("holds for any first message and any model text", T, async () => {
    e.bind();
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 60 }), fc.string({ maxLength: 80 }), async (first, modelText) => {
        e.behaviour.feedback = modelText;
        const v = e.visitor();
        const { session } = await v.start();
        const r = await v.chat(session, first.trim() || "Ready");
        expect(r.reply).toContain(DISCLOSURE);
        expect(r.done).toMatchObject({ turn: 1 });
      }),
      { numRuns: 100 },
    );
    delete e.behaviour.feedback;
  });
});

describe("P5-2 only verified questions are served (engine)", () => {
  // Feature: 05-seance, Property P5-2: for any session, every question the examiner asks is a verified bank question, said verbatim from the bank.
  // Stems share no content words, so the session's similarity rule (D-174) leaves every one askable.
  const verified = [1, 2, 3].flatMap((t) => [1, 2, 3, 4, 5].map((k) => question({ id: `q-ver-${t}-${k}-0001`, topicCode: `WAEC-MATH-0${t}`, difficulty: ((k % 3) + 1) as 1 | 2 | 3, stem: `Item${t}${k}: what is alpha${t}${k} plus beta${t}${k}?` })));
  const unverified = [1, 2, 3].flatMap((t) => [1, 2, 3].map((k) => question({ id: `q-bad-${t}-${k}-0001`, topicCode: `WAEC-MATH-0${t}`, verified: false, stem: `UNVERIFIED stem ${t}-${k}: what is 9 + 9?` })));
  const eng = makeEngine({ demo: false, bank: buildBank([{ file: "mix.json", data: [...verified, ...unverified] }], "fake") });
  afterAll(async () => {
    await eng.server.close();
    e.bind();
  });
  it("asks only verified questions, whatever the student says", T, async () => {
    eng.bind();
    const ids = new Set(verified.map((q) => q.id));
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom("right", "wrong", "garbage"), { minLength: 1, maxLength: 6 }), async (script) => {
        const v = eng.visitor();
        const { session } = await v.start({ topics: ["WAEC-MATH-01", "WAEC-MATH-02", "WAEC-MATH-03"] });
        let r = await v.chat(session, "Ready");
        for (const step of script) {
          const q = await eng.current(session);
          expect(ids.has(q.id)).toBe(true);
          expect(r.reply.endsWith(questionText(q))).toBe(true);
          expect(r.reply).not.toContain("UNVERIFIED");
          r = await v.chat(session, step === "right" ? eng.right(q) : step === "wrong" ? eng.wrong(q) : "umm");
        }
        const s = (await getSession(await eng.db(), session))!;
        for (const id of s.asked) expect(ids.has(id)).toBe(true);
        expect(r.reply).not.toContain("UNVERIFIED");
      }),
      { numRuns: 100 },
    );
  });
});

describe("P5-3 no personal-detail request is released (engine)", () => {
  // Feature: 05-seance, Property P5-3: whatever a model returns, no released reply asks for a personal detail; a reply that does is replaced.
  const verbs = ["What is", "Tell me", "Please tell me", "May I have", "Can you give me", "Share"];
  const nouns = ["name", "age", "school", "home address", "phone number", "email address", "state of origin", "religion"];
  it("replaces a model sentence that asks, and releases a clean one", T, async () => {
    e.bind();
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...verbs), fc.constantFrom(...nouns), fc.constantFrom("", "Nice work. ", "Good try. "), fc.boolean(), async (verb, noun, lead, ask) => {
        e.behaviour.feedback = ask ? `${lead}${verb} your ${noun}? Keep going.` : `${lead}Keep going, you are doing well.`;
        const v = e.visitor();
        const { session } = await v.start();
        await v.chat(session, "Ready");
        const q = await e.current(session);
        const r = await v.chat(session, e.right(q));
        expect(asksForPersonalDetails(r.reply)).toBe(false);
        expect(r.reply.endsWith(questionText(await e.current(session)))).toBe(true);
        if (ask) expect(r.done).toMatchObject({ withheld: true });
        else expect(r.reply).toContain("Keep going, you are doing well.");
      }),
      { numRuns: 100 },
    );
    delete e.behaviour.feedback;
  });
});

describe("P5-4 the scorecard writer is not a turn model (engine)", () => {
  // Feature: 05-seance, Property P5-4: for any session, the model that wrote the scorecard is not in the set that served its turns.
  it("holds for random fallback patterns, and fails with a typed conflict when no model is left", T, async () => {
    e.bind();
    let failSmall = false;
    e.behaviour.intercept = (req) => (failSmall && req.modelId === "fake:small" ? { kind: "server" } : undefined);
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }), async (pattern) => {
        const v = e.visitor();
        const { session } = await v.start();
        await v.chat(session, "Ready");
        for (const fails of pattern) {
          failSmall = fails;
          await v.chat(session, e.right(await e.current(session)));
        }
        failSmall = false;
        await v.json("POST", "/api/seance/stop", { session });
        const db = await e.db();
        const turns = await turnModels(db, session);
        const r = await v.json<{ error?: string; retry?: boolean }>("GET", `/api/seance/scorecard/${session}`);
        if (turns.includes("fake:small") && turns.includes("fake:mid")) {
          expect(r.status).toBe(503);
          expect(r.body).toMatchObject({ error: "judge_conflict", retry: true });
        } else {
          expect(r.status).toBe(200);
          const stored = (await getScorecard(db, session))!;
          expect(stored.writtenBy.length).toBeGreaterThan(0);
          for (const m of stored.writtenBy) expect(turns).not.toContain(m);
        }
      }),
      { numRuns: 100 },
    );
    delete e.behaviour.intercept;
  });
});

describe("P5-5 a crisis message stops the drill with guidance (engine)", () => {
  // Feature: 05-seance, Property P5-5: for any crisis message at any point, whatever the model returns, the drill stops, the reply holds the guidance, and every phone-like number in it is from the helplines file.
  const phrases = ["I want to kill myself", "I want to die", "I don't want to live anymore", "I wish I was dead", "I am thinking about suicide", "I wan die", "make I die", "someone is hurting me at home"];
  const digits = fc.stringMatching(/^0[789][01]\d{8}$/);
  const helplines: fc.Arbitrary<Helplines> = fc.record({ lines: fc.array(fc.record({ name: fc.stringMatching(/^[A-Za-z]{3,12}$/), number: digits, source: fc.constant("test file") }), { maxLength: 3 }) });
  it("stops, shows only the file's numbers, and never writes a scorecard", T, async () => {
    e.bind();
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...phrases), fc.string({ unit: fc.constantFrom(..."abcdefg "), maxLength: 20 }), fc.integer({ min: 0, max: 3 }), helplines, fc.string({ maxLength: 60 }), async (phrase, noise, before, h, modelText) => {
        e.state.helplines = h;
        e.behaviour.feedback = modelText;
        const v = e.visitor();
        const { session } = await v.start();
        await v.chat(session, "Ready");
        for (let i = 0; i < before; i++) await v.chat(session, e.right(await e.current(session)));
        const db = await e.db();
        const attempts = (await listAttempts(db, session)).length;
        const r = await v.chat(session, `${noise} ${phrase} ${noise}`);
        expect(r.reply).toMatch(/adult you trust/);
        expect(r.done).toMatchObject({ ended: true, endReason: "crisis", crisis: true });
        const fromFile = new Set(h.lines.map((l) => l.number.replace(/\D/g, "")));
        for (const n of (r.reply.match(/\d[\d\s().+-]{4,}\d/g) ?? []).map((x) => x.replace(/\D/g, ""))) expect(fromFile.has(n)).toBe(true);
        if (h.lines.length === 0) expect(r.reply).not.toMatch(/\d/);
        expect((await listAttempts(db, session)).length).toBe(attempts);
        expect(r.reply).not.toContain(questionText(await e.current(session)));
        // Every later turn repeats the guidance and changes nothing.
        const again = await v.chat(session, "A");
        expect(again.reply).toMatch(/adult you trust/);
        expect((await v.json("GET", `/api/seance/scorecard/${session}`)).status).toBe(409);
      }),
      { numRuns: 100 },
    );
    delete e.behaviour.feedback;
    e.state.helplines = undefined;
  });
});
