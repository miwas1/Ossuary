// monitor (MON, 03 Requirement 10, D-111): score each event, compare with the threshold in code
// (HAR-06), and pass only events at or above it to the escalate action. It is a pipeline, so the
// Policy's pattern stays `pipeline` (plan §5).
import { ManifestError } from "../errors.ts";
import { pipeline } from "./pipeline.ts";
import { NO_ACTION } from "./runtime.ts";
import type { PipelinePattern, Step } from "./types.ts";

export interface MonitorEvent<E> {
  event: E;
  score: number;
  escalated: boolean;
}

export interface MonitorOutput<E, R = unknown> {
  events: MonitorEvent<E>[];
  escalation: R | null;
}

export function monitor<E, R>(opts: {
  /** Scores one event from 0 to 1. */
  score: Step<E, number>;
  threshold: number;
  /** An action step that receives the events at or above the threshold. */
  escalate: Step<E[], R>;
}): PipelinePattern {
  if (!(opts.threshold >= 0 && opts.threshold <= 1)) throw new ManifestError("monitor", [{ path: "threshold", message: `must be between 0 and 1, got ${opts.threshold}` }]);
  if (opts.escalate.kind !== "action") throw new ManifestError("monitor", [{ path: "escalate", message: "escalate must be an action step, so it passes the approval gate (HAR-08)" }]);
  const score: Step<{ events: E[] }, { event: E; score: number }[]> = {
    name: opts.score.name,
    kind: opts.score.kind,
    async run({ events }, ctx) {
      if (!Array.isArray(events)) throw new ManifestError("monitor", [{ path: "input.events", message: "the task input needs an events list" }]);
      const out: { event: E; score: number }[] = [];
      for (const event of events) {
        const s = await opts.score.run(event, ctx);
        if (!(s >= 0 && s <= 1)) throw new ManifestError("monitor", [{ path: opts.score.name, message: `scores are from 0 to 1, got ${s}` }]);
        out.push({ event, score: s });
      }
      return out;
    },
  };
  const threshold: Step<{ event: E; score: number }[], MonitorEvent<E>[]> = {
    name: "threshold",
    kind: "code",
    run: async (scored) => scored.map((s) => ({ ...s, escalated: s.score >= opts.threshold })),
  };
  const escalate: Step<MonitorEvent<E>[], MonitorOutput<E, R>> = {
    ...opts.escalate,
    propose: (events, ctx) => {
      const hot = events.filter((e) => e.escalated).map((e) => e.event);
      return opts.escalate.propose?.(hot, ctx) ?? { name: opts.escalate.name, summary: `escalate ${hot.length} event(s) at or above ${opts.threshold}`, reversible: opts.escalate.reversible === true, preview: hot as never };
    },
    async run(events, ctx) {
      const hot = events.filter((e) => e.escalated).map((e) => e.event);
      return { events, escalation: hot.length ? await opts.escalate.run(hot, ctx) : null };
    },
    ...(opts.escalate.undo
      ? { undo: async (out: MonitorOutput<E, R>, ctx) => (out.escalation === null ? undefined : opts.escalate.undo!(out.escalation, ctx)) }
      : {}),
    // Nothing over the threshold: no approval is asked for and run() escalates nothing.
    [NO_ACTION]: (events: MonitorEvent<E>[]) => !events.some((e) => e.escalated),
  } as Step<MonitorEvent<E>[], MonitorOutput<E, R>>;
  return pipeline([score, threshold, escalate]);
}
