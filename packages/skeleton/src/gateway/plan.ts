// Attempt planning (Requirements 12 and 14, D-70). Two pure functions: planAttempts decides which
// candidate models may take a call, and nextMove decides what to do after a failed attempt.
import type { FailureClass, SkipReason } from "../errors.ts";
import { ModelNotAllowedError } from "../errors.ts";
import { isPlaceholder, PLACEHOLDER, vendorOf, type Models, type ModelStep, type Product, type Tier } from "../manifest/schemas.ts";
import { documentCount, imageCount, promptTokenEstimate } from "./estimate.ts";
import type { Segment } from "./types.ts";

/** The skeleton's own routing entry for guard-classifier calls, callable from any step (D-115). */
export const GUARD_STEP = "guard";
export const BUILTIN_GUARD_ENTRY: ModelStep = { tier: "small", effort: "low", thinking: "off", max_output_tokens: 300, thinking_tokens: 1_024 };

export interface Candidate {
  id: string;
  slot: "primary" | "fallback";
  estimate: number;
  limit: number | null;
  skip?: SkipReason;
}

export interface PlanInput {
  tier: { primary: string; fallback: string };
  excluded: ReadonlySet<string>;
  killedVendors: ReadonlySet<string>;
  segments: readonly Segment[];
  prices: Models["prices"];
}

export function planAttempts(input: PlanInput): Candidate[] {
  const ids: [string, "primary" | "fallback"][] = [[input.tier.primary, "primary"]];
  if (!isPlaceholder(input.tier.fallback)) ids.push([input.tier.fallback, "fallback"]);
  const images = imageCount(input.segments);
  const documents = documentCount(input.segments);
  return ids.map(([id, slot]) => {
    const price = input.prices[id];
    const allowance = price?.image_input_tokens;
    const pages = price?.pdf_page_tokens;
    const estimate = promptTokenEstimate(input.segments, allowance ?? 0, pages ?? 0);
    const limit = price?.max_prompt_tokens ?? null;
    let skip: SkipReason | undefined;
    if (input.excluded.has(id)) skip = "judge_excluded";
    else if (images > 0 && allowance === undefined) skip = "no_image_allowance";
    else if (documents > 0 && pages === undefined) skip = "no_document_allowance";
    else if (limit !== null && estimate > limit) skip = "prompt_too_long";
    else if (slot === "primary" && input.killedVendors.has(vendorOf(id))) skip = "killed";
    return skip ? { id, slot, estimate, limit, skip } : { id, slot, estimate, limit };
  });
}

/** The app's `models` block in product.yaml (D-140). */
export type ModelAllowance = NonNullable<Product["models"]>;
const FAKE_VENDOR_NAMES: readonly string[] = ["fake", "fake-b"];
/**
 * A vendor passes when the allowlist names it. The fake vendors of tests and provider=fake runs also pass,
 * unless the allowlist itself names a fake vendor (which is how the allowlist is tested). D-50.
 */
export function vendorAllowed(vendor: string, allow: ModelAllowance): boolean {
  if (allow.vendors.includes(vendor)) return true;
  return FAKE_VENDOR_NAMES.includes(vendor) && !allow.vendors.some((v) => FAKE_VENDOR_NAMES.includes(v));
}
/**
 * The tier's primary and fallback after the app's allowlist. A tier outside `allow.tiers`, or a primary
 * from an outside vendor, is refused. With `other-allowed-tier` the fallback is the primary of another
 * allowed tier; a fallback from an outside vendor becomes a placeholder, which planAttempts skips.
 */
export function allowedTier(models: Models, name: Tier, allow?: ModelAllowance): { primary: string; fallback: string } {
  const tier = models.tiers[name];
  if (!allow) return tier;
  if (!allow.tiers.includes(name)) throw new ModelNotAllowedError(`tier "${name}" is outside this app's allowed tiers (${allow.tiers.join(", ")})`);
  if (!vendorAllowed(vendorOf(tier.primary), allow)) throw new ModelNotAllowedError(`the "${name}" tier's primary is from vendor "${vendorOf(tier.primary)}", outside this app's allowed vendors (${allow.vendors.join(", ")})`);
  let fallback = tier.fallback;
  if (allow.fallback === "other-allowed-tier") {
    const other = allow.tiers.find((t) => t !== name);
    fallback = other ? models.tiers[other].primary : `${vendorOf(tier.primary)}:${PLACEHOLDER}`;
  }
  if (isPlaceholder(fallback) || !vendorAllowed(vendorOf(fallback), allow) || fallback === tier.primary) fallback = `${vendorOf(tier.primary)}:${PLACEHOLDER}`;
  return { primary: tier.primary, fallback };
}

/** Every model a call may reach under the allowlist: each allowed tier's primary and its allowed fallback (D-140). */
export function allowedModelIds(models: Models, allow: ModelAllowance): Set<string> {
  const ids = new Set<string>();
  for (const name of allow.tiers) {
    try {
      const tier = allowedTier(models, name, allow);
      ids.add(tier.primary);
      if (!isPlaceholder(tier.fallback)) ids.add(tier.fallback);
    } catch (err) {
      if (!(err instanceof ModelNotAllowedError)) throw err; // a tier whose primary is from an outside vendor adds nothing
    }
  }
  return ids;
}

export type Move = "retry-same" | "switch" | "stop";

export interface MoveInput {
  failure: FailureClass;
  slot: "primary" | "fallback";
  /** True when this attempt's vendor was already retried in this call. */
  vendorRetried: boolean;
  retryAfterMs?: number | undefined;
  retryWaitMs: number;
  remainingMs: number;
  /** True when the timeout came from the task's time cap rather than the step's timeout. */
  timeCapHit: boolean;
  fallbackAvailable: boolean;
}

export function nextMove(m: MoveInput): Move {
  if (m.failure === "client") return "stop";
  if (m.failure === "timeout" && m.timeCapHit) return "stop";
  if (
    m.failure === "rate_limited" &&
    m.retryAfterMs !== undefined &&
    m.retryAfterMs <= m.retryWaitMs &&
    m.retryAfterMs < m.remainingMs &&
    !m.vendorRetried
  ) {
    return "retry-same";
  }
  return m.slot === "primary" && m.fallbackAvailable ? "switch" : "stop";
}
