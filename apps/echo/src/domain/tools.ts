// Echo's one app MCP tool: the word-limit check, in code (HAR-06), so agents can test a draft.
import type { McpAppTool } from "@ossuary/skeleton";
import { z } from "zod";
import { MAX_WORDS, wordLimit } from "./word-limit.ts";

const count_words: McpAppTool<{ text: string }, { words: number; within_limit: boolean; limit: number }> = {
  description: `Count the words in a draft epitaph and say whether it is within Echo's ${MAX_WORDS}-word limit.`,
  input: z.object({ text: z.string().max(2_000) }),
  output: z.object({ words: z.number().int().min(0), within_limit: z.boolean(), limit: z.number().int() }),
  run: async ({ text }) => {
    const r = wordLimit(text);
    return { words: r.words, within_limit: r.ok, limit: MAX_WORDS };
  },
};

export const tools = { count_words };
