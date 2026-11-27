// The examiner's fixed lines, said from code so a model can't leave them out or reword them (Requirement 11, P5-1).
// Pure: no I/O.

/** Said first, in text and in voice. It says what the examiner is, and that nothing leaves the app. */
export const OPENING_LINE = "Hello, I'm the Spectral Examiner, an AI. This is practice only, so nothing here is shared with anyone. Shall we begin?";

/** The words every first turn must contain. */
export const DISCLOSURE = "the Spectral Examiner, an AI";

export const CLOSING_LINE = "That's the end of this practice. Well done for sticking with it. Your scorecard is ready, and it shows what to study next.";

export const hasDisclosure = (text: string): boolean => text.includes(DISCLOSURE);

/**
 * The first examiner turn, whatever a model said: if it doesn't already disclose that the examiner is an AI, the
 * opening line goes in front of it (P5-1).
 */
export function ensureDisclosure(firstTurnText: string): string {
  if (hasDisclosure(firstTurnText)) return firstTurnText;
  const rest = firstTurnText.trim();
  return rest ? `${OPENING_LINE} ${rest}` : OPENING_LINE;
}

/** True when the first assistant message of a transcript is the opening line (a voice agent that said it itself). */
export const startedWithOpening = (transcript: readonly { role: string; content: string }[]): boolean => {
  const first = transcript.find((m) => m.role === "assistant");
  return !!first && hasDisclosure(first.content);
};
