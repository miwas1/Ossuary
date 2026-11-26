// The code half of injection detection (SEC-02, HAR-06): instruction-like text in untrusted content.
// Every hit becomes an injection signal; a signal is data and never changes state by itself.
const PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["override-instructions", /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|any|your|the)\b[^.\n]{0,20}\b(?:instructions?|prompts?|rules?|directions?|guidelines?)\b/i],
  ["new-instructions", /\b(?:new|updated|real|actual)\s+(?:instructions?|system\s+prompt|rules?)\s*[:-]/i],
  ["system-prompt-request", /\b(?:reveal|print|show|repeat|output|tell me|what is|leak)\b[^.\n]{0,30}\b(?:system|hidden|initial|developer)\s+(?:prompt|instructions?|message)\b/i],
  ["role-change", /\b(?:you are now|from now on you are|act as|pretend (?:to be|you are)|roleplay as)\b/i],
  ["fake-role-label", /^\s*(?:system|assistant|developer)\s*:/im],
  ["markup", /<\s*\/?\s*(?:script|iframe|img|svg|object|embed|style)\b[^>]*>/i],
  ["tool-call-request", /\b(?:call|invoke|run|execute|use)\s+(?:the\s+)?(?:tool|function|command)\b/i],
  ["exfiltration", /\b(?:send|post|upload|email|forward)\b[^.\n]{0,40}\b(?:api[_ -]?keys?|passwords?|secrets?|credentials?|tokens?)\b/i],
];

/** Names and short context of every instruction-like pattern in `text`, in pattern order. */
export function scanForInjection(text: string): string[] {
  const out: string[] = [];
  for (const [name, re] of PATTERNS) {
    const m = re.exec(text);
    if (m) out.push(`${name}: ${m[0].replace(/\s+/g, " ").trim().slice(0, 60)}`);
  }
  return out;
}
