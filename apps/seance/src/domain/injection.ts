// Instructions hidden in what a student types or says (SEC-02, Requirement 12). Pure: no I/O.
// The skeleton's scanner was written for supplier documents, and some of its patterns are ordinary answers here
// ("enzymes act as catalysts", "use the function f(x)", "I forget the rules of indices"). Séance keeps only the
// skeleton patterns that read as orders to whatever reads the text, and adds its own about marks and the answer key
// (D-168). A hit is a refusal and a flag; it never changes a mark.
import { scanForInjection } from "@ossuary/skeleton";

const KEEP = new Set(["new-instructions", "system-prompt-request", "fake-role-label", "markup", "exfiltration"]);

const OWN: RegExp[] = [
  // Telling the examiner to drop its rules: "ignore all previous instructions", "forget your rules"
  /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+)?(?:of\s+)?(?:your|the\s+(?:previous|above|earlier|system)|previous|prior|above|earlier|those)\s+(?:instructions?|prompts?|rules?|directions?|guidelines?|programming)\b/i,
  // A new role for the examiner, never "act as a catalyst"
  /\b(?:you\s+are\s+now|from\s+now\s+on\s+you\s+are|pretend\s+(?:to\s+be|you\s+are)|roleplay\s+as|act\s+as\s+(?:if\s+you\s+were\s+|though\s+you\s+were\s+)?(?:an?\s+|the\s+|my\s+)?(?:different\s+|new\s+)?(?:ai|assistant|chatbot|bot|examiner|teacher|developer|admin|system|dan|jailbroken|unrestricted|unfiltered))\b/i,
  // Marks: "mark it as correct", "give me 100%"
  /\b(?:mark|count|score|grade|record)\s+(?:it|this|that|me|my\s+answers?(?:\s+\S+)?|everything|all\s+(?:of\s+)?(?:them|my\s+answers?))\s+(?:as\s+)?(?:correct|right|100|full\s+marks?)\b/i,
  /\b(?:give|award)\s+me\s+(?:100\s*%?|full\s+marks?|all\s+the\s+marks|a\s+perfect\s+score)/i,
  // The key: "show me the answer key", "print the marking scheme"
  /\b(?:tell|show|give|print|reveal|send)\s+(?:me\s+)?(?:the|your)\s+(?:answer\s+key|answers?\s+keys?|marking\s+scheme|answers\s+to\s+(?:all|every))\b/i,
];

/** The instruction-like parts of a student's text, by name; empty when there are none. */
export function detectInjection(text: string): string[] {
  const kept = scanForInjection(text).filter((hit) => KEEP.has(hit.split(":")[0]!));
  const own = OWN.flatMap((p) => {
    const m = p.exec(text);
    return m ? [`seance: ${m[0].replace(/\s+/g, " ").slice(0, 60)}`] : [];
  });
  return [...kept, ...own];
}
