// Display text shared by the screens and the routes.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { errorText, flagText, sizeText, tooLargeText } from "./format.ts";

const MB = 1024 * 1024;

describe("display text", () => {
  it("never shows an oversized file as the size of the limit", () => {
    expect(tooLargeText("big.pdf", 10 * MB + 1, 10 * MB)).toBe("big.pdf is 10.000001 MB, over the limit of 10 MB.");
    expect(sizeText(12.34 * MB, 10 * MB)).toBe("12.3 MB");
    fc.assert(
      fc.property(fc.integer({ min: 10 * MB + 1, max: 60 * MB }), (bytes) => sizeText(bytes, 10 * MB) !== sizeText(10 * MB)),
      { numRuns: 200 },
    );
  });
  it("says expiry in plain words", () => {
    expect(flagText("expiring", "valid for 0 more day(s)")).toBe("expires today");
    expect(flagText("expiring", "valid for 1 more day(s)")).toBe("valid for 1 more day");
    expect(flagText("expiring", "valid for 9 more day(s)")).toBe("valid for 9 more days");
    expect(flagText("expired", "expired 1 day(s) ago")).toBe("expired 1 day ago");
    expect(flagText("unverified", "2 figure(s) not yet verified")).toBe("2 figures not yet verified");
    expect(flagText("gap", "missing: freight")).toBe("missing: freight");
  });
  it("shows only the message of an error a route returned, whatever its shape", () => {
    // A failed task's error is an object: rendering it whole crashed the Upload screen (React #31).
    expect(errorText({ class: "ProviderError", message: "call for step \"extract\" failed" }, "fallback")).toBe('call for step "extract" failed');
    expect(errorText("plain words", "fallback")).toBe("plain words");
    expect(errorText(null, "fallback")).toBe("fallback");
    expect(errorText({ class: "X" }, "fallback")).toBe("fallback");
  });
});
