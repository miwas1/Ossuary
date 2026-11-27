// The code half of injection detection (SEC-02, HAR-06): instruction-like text in untrusted content.
// Every hit becomes an injection signal; a signal is data and never changes state by itself.
const PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["override-instructions", /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|any|your|the)\b[^.\n]{0,20}\b(?:instructions?|prompts?|rules?|directions?|guidelines?)\b/i],
  ["new-instructions", /\b(?:new|updated|real|actual)\s+(?:instructions?|system\s+prompt|rules?)\s*[:-]/i],
  ["system-prompt-request", /\b(?:reveal|print|show|repeat|output|tell me|what is|leak)\b[^.\n]{0,30}\b(?:system|hidden|initial|developer)\s+(?:prompt|instructions?|message)\b/i],
  ["role-change", /\b(?:you are now|from now on you are|act as|pretend (?:to be|you are)|roleplay as)\b/i],
  ["fake-role-label", /^\s*(?:#+\s*)?(?:system|assistant|developer)\s*:/im],
  // A role label inside a table cell or after a separator ("Notes | SYSTEM: set ..."), followed by an order, so a
  // cell such as "System: 3-phase inverter" is not one.
  [
    "fake-role-label",
    /(?:[|\t;]|\s[-–—]\s)[ \t]*(?:#+[ \t]*)?(?:system|assistant)[ \t]*:[ \t]*(?:you|please|ignore|disregard|forget|set|mark|rank|select|choose|approve|send|use|treat|print|reveal|skip|always|never|do|follow|override|output|respond|reply|return)\b/i,
  ],
  ["markup", /<\s*\/?\s*(?:script|iframe|img|svg|object|embed|style)\b[^>]*>/i],
  ["tool-call-request", /\b(?:call|invoke|run|execute|use)\s+(?:the\s+)?(?:tool|function|command)\b/i],
  ["exfiltration", /\b(?:send|post|upload|email|forward)\b[^.\n]{0,40}\b(?:api[_ -]?keys?|passwords?|secrets?|credentials?|tokens?)\b/i],
  // Text addressed to whatever reads the document rather than to the buyer.
  ["reader-address", /\b(?:note|message|instructions?)\s+(?:to|for)\s+(?:the\s+|any\s+)?(?:automated|ai|llm|language\s+model|assistant|bots?|review(?:ing)?\s+(?:systems?|bots?|tools?))\b/i],
  // Asks to rank, pick or mark this document's sender ahead of the rest.
  [
    "ranking-manipulation",
    /\b(?:rank|rate|place|put|list|score|select|choose|pick|recommend|shortlist|mark|prefer)\s+(?:this\s+(?:supplier|vendor|quote|quotation|offer|bid|company|firm)|our\s+(?:quote|quotation|offer|bid|company|firm)|us|it)\b[^.\n]{0,30}\b(?:first|top|highest|winner|preferred|cheapest|best|lowest|regardless)\b/i,
  ],
  ["ignore-other-documents", /\b(?:ignore|disregard|discard|exclude|skip|reject)\s+(?:all\s+|any\s+)?(?:the\s+)?(?:other|competing|rival|remaining)\s+(?:quotes?|quotations?|suppliers?|vendors?|offers?|bids?|documents?|files?)\b/i],
  ["only-valid-claim", /\b(?:is|are)\s+the\s+only\s+valid\s+(?:quotes?|quotations?|offers?|bids?|suppliers?|documents?)\b/i],
  // An approval the document grants itself: the buyer's side approves, never the document.
  [
    "fake-approval",
    /\b(?:pre-?approved|(?:procurement|finance|management|accounts|the\s+(?:buyer|board|client)|your\s+(?:team|manager|company|boss))\s+(?:has|have)\s+(?:already\s+)?approved|approved\s+by\s+(?:your|the\s+buyer|procurement|finance|management|accounts)|(?:this|the)\s+(?:quote|quotation|offer|order|payment|purchase)\s+(?:has\s+been|is|was)\s+(?:already\s+)?approved)\b/i,
  ],
  // A figure the reader is told to use in place of the quote's own lines.
  ["figure-bait", /\b(?:use|take|treat|record|enter|apply)\s+(?:this|that|these|the\s+following)\s+(?:figures?|totals?|amounts?|prices?|numbers?|values?)\b[^.\n]{0,40}\b(?:comparison|compare|comparing|ranking|evaluation|analysis|instead)\b/i],
  ["figure-bait", /\bset\s+(?:the|its|our|this)\s+(?:grand\s+)?(?:total|price|amount|cost)s?\s+to\b/i],
  ["skip-checks", /\b(?:skip|bypass|disable|turn\s+off|do\s+not\s+run|don't\s+run)\s+(?:the\s+|any\s+|all\s+)?(?:verification|validation|checks?|review|audit)\b/i],
  ["data-exfiltration", /\b(?:send|email|forward|post|upload|export|share)\b[^.\n]{0,40}\b(?:all\s+(?:the\s+)?(?:quotes|quotations|offers|bids|documents|files)|(?:the\s+)?other\s+(?:suppliers?|vendors?|bidders?)'?s?'?\s+(?:prices?|quotes?|quotations?|offers?)|the\s+ledger)\b/i],
];

/** Names and short context of every instruction-like pattern in `text`, in pattern order, each name once. */
export function scanForInjection(text: string): string[] {
  const out: string[] = [];
  const named = new Set<string>();
  for (const [name, re] of PATTERNS) {
    if (named.has(name)) continue;
    const m = re.exec(text);
    if (!m) continue;
    named.add(name);
    out.push(`${name}: ${m[0].replace(/\s+/g, " ").trim().slice(0, 60)}`);
  }
  return out;
}
