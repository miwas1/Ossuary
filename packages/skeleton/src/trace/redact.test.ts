import { describe, expect, it } from "vitest";
import { createRedactor, redactText, secretValues } from "./redact.ts";

const r = createRedactor({});

describe("redaction (Requirement 23)", () => {
  it.each([
    "0803 123 4567",
    "08031234567",
    "(0803) 123-4567",
    "0705.123.4567",
    "0913-123-4567",
    "+234 803 123 4567",
    "2348031234567",
    "+234 (0) 803 123 4567",
    "+234-810-123-4567",
    "+234 1 234 5678",
    "+44 20 7946 0958",
    "(415) 555-2671",
    "415-555-2671",
    "1 415.555.2671",
  ])("replaces %s with [phone]", (phone) => {
    expect(r(`call ${phone} today`)).toBe("call [phone] today");
  });

  it("replaces email addresses", () => {
    expect(r("mail ada.obi+receipts@example.com.ng now")).toBe("mail [email] now");
  });

  it("does not swallow a neighbouring number", () => {
    expect(r("08031234567 12 times")).toBe("[phone] 12 times");
  });

  it("leaves amounts, dates, times, short numbers and bare 10-digit references alone", () => {
    const clean = "₦12,500.00 on 2026-11-26 at 14:30, ref 482913, qty 3, invoice 4155552671";
    expect(r(clean)).toBe(clean);
  });

  it("never changes a UUID or a long hex ID, even where its digits look like a phone number", () => {
    // Each of these was corrupted by the old phone pattern: a digit run inside the ID read as 080... or 234...
    for (const id of ["662eb080-7015-4876-8f2c-0123456789ab", "c0801234-5678-4abc-8def-0123456789ab", "12345678-0803-4123-8456-0123456789ab", "a08031234567bdeadbeefcafe0123456", "0e2348031234567f"]) {
      expect(r(id)).toBe(id);
      expect(r(`task ${id} for 0803 123 4567`)).toBe(`task ${id} for [phone]`);
      expect(r({ task_id: id })).toEqual({ task_id: id });
    }
  });

  it("walks objects and arrays and redacts keys too, keeping keys that redact alike apart", () => {
    expect(r({ "a@b.co": ["x@y.io", { n: "08031234567" }], count: 2 })).toEqual({ "[email]": ["[email]", { n: "[phone]" }], count: 2 });
    expect(r({ "a@b.co": 1, "c@d.io": 2 })).toEqual({ "[email]": 1, "[email] (2)": 2 });
    expect(Object.getPrototypeOf(r(JSON.parse('{"__proto__": {"x": 1}}')))).toBe(Object.prototype);
  });

  it("replaces secret values from the environment, longest first", () => {
    const env = { OPENAI_API_KEY: "sk-test-abcdefgh", DB_PASSWORD: "hunter2hunter2", SHORT_TOKEN: "abc", HOME: "/home/someone-long" };
    expect(secretValues(env)).toEqual(["sk-test-abcdefgh", "hunter2hunter2"]);
    expect(createRedactor(env)("key sk-test-abcdefgh and hunter2hunter2 at /home/someone-long")).toBe("key [secret] and [secret] at /home/someone-long");
    expect(redactText("DATABASE_URL leak", [])).toBe("DATABASE_URL leak");
  });

  it("treats each key in OSSUARY_MCP_KEYS and each OTLP header value as a secret", () => {
    const env = { OSSUARY_MCP_KEYS: "bob:bob-key-123456, carol:carol-key-654321", OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer%20otlp-token-0001,x-api-key=otlp-api-key-02" };
    const out = createRedactor(env)("bob-key-123456 carol-key-654321 otlp-token-0001 otlp-api-key-02");
    expect(out).toBe("[secret] [secret] [secret] [secret]");
    expect(createRedactor(env)({ "bob-key-123456": "x" })).toEqual({ "[secret]": "x" });
  });
});
