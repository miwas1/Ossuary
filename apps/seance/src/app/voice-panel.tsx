"use client";
// Talking to the examiner (Requirement 23, D-18). This is the only place the ElevenLabs browser SDK is used.
// The browser asks our server for a signed URL (the key stays there), opens the conversation with the session ID
// as extra body so every voice turn lands in the same session, and says the opening line first. Any failure (no
// microphone, no key, a dropped connection) is reported upward and the room offers typing with the same session.
import { ConversationProvider, useConversation } from "@elevenlabs/react";
import type { OrbState } from "@ossuary/skeleton/ui";
import { useEffect, useRef, useState } from "react";
import { OPENING_LINE } from "../domain/opening.ts";
import { send } from "./_lib/client.ts";

export interface VoiceEvents {
  session: string;
  onLine(speaker: "examiner" | "student", text: string): void;
  /** Voice can't carry on; the room switches to typing. */
  onFailure(message: string): void;
  onOrb(level: number, state: OrbState): void;
  /** The server ended the practice (time, turn limit, crisis or stop). */
  onEnded(): void;
}

export default function VoicePanel(props: VoiceEvents) {
  return (
    <ConversationProvider>
      <Inner {...props} />
    </ConversationProvider>
  );
}

const ORB_FPS = 15;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function Inner({ session, onLine, onFailure, onOrb, onEnded }: VoiceEvents) {
  const [phase, setPhase] = useState<"idle" | "connecting" | "live">("idle");
  const ending = useRef(false);
  const conv = useConversation({
    onMessage: ({ message, role }) => onLine(role === "user" ? "student" : "examiner", message),
    onConnect: () => setPhase("live"),
    onDisconnect: () => {
      setPhase("idle");
      if (!ending.current) onFailure("The voice connection dropped. You can keep going by typing.");
    },
    onError: () => onFailure("The voice connection had a problem. You can keep going by typing."),
  });

  const begin = async () => {
    setPhase("connecting");
    ending.current = false;
    try {
      // Ask for the microphone first, so a refusal is a kind message and not a half-open call.
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      mic.getTracks().forEach((t) => t.stop());
      const res = await fetch(`/api/voice/signed-url?session=${encodeURIComponent(session)}`);
      if (!res.ok) throw new Error("no signed url");
      const { url } = (await res.json()) as { url: string };
      conv.startSession({ signedUrl: url, connectionType: "websocket", customLlmExtraBody: { session }, overrides: { agent: { firstMessage: OPENING_LINE } } });
    } catch {
      setPhase("idle");
      onFailure("Talking isn't available here, or the microphone is blocked. You can type your answers instead.");
    }
  };

  // The orb follows the audio level; under reduced motion it stays still. The room re-renders only when the orb would
  // look different: at most ORB_FPS times a second, and only for a change of state or of a tenth in level, so a cheap
  // phone isn't redrawing the whole room on every animation frame.
  const lastOrb = useRef<{ level: number; state: OrbState; at: number } | null>(null);
  useEffect(() => {
    if (phase !== "live") {
      lastOrb.current = null;
      return onOrb(0, "idle");
    }
    const still = reducedMotion();
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const prev = lastOrb.current;
      if (prev && now - prev.at < 1000 / ORB_FPS) return;
      const speaking = conv.isSpeaking;
      const state: OrbState = speaking ? "speaking" : "listening";
      const level = still ? 0 : Math.round((speaking ? conv.getOutputVolume() : conv.getInputVolume()) * 10) / 10;
      if (prev && prev.state === state && prev.level === level) return;
      lastOrb.current = { level, state, at: now };
      onOrb(level, state);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [phase, conv.isSpeaking]);

  // The server decides when a practice ends (time, turns, crisis); voice only hears about it by asking.
  useEffect(() => {
    if (phase !== "live") return;
    const t = setInterval(() => {
      void send<{ ended: boolean }>("GET", `/api/seance/session/${session}`).then(
        (v) => {
          if (v.ended) {
            ending.current = true;
            conv.endSession();
            onEnded();
          }
        },
        () => undefined,
      );
    }, 3000);
    return () => clearInterval(t);
  }, [phase, session]);

  const stopTalking = () => {
    ending.current = true;
    conv.endSession();
    onFailure("Talking stopped. You can keep going by typing.");
  };

  return (
    <div className="bone-actions" data-bone="voice-panel">
      {phase === "idle" ? <button type="button" className="bone-button" data-variant="primary" onClick={() => void begin()}>Start talking</button> : null}
      {phase === "connecting" ? <span role="status">Connecting the microphone…</span> : null}
      {phase === "live" ? (
        <>
          <span role="status">{conv.isSpeaking ? "The examiner is speaking. Talk over it to interrupt." : "Listening. Speak your answer."}</span>
          <button type="button" className="bone-button" onClick={() => conv.setMuted(!conv.isMuted)} aria-pressed={conv.isMuted}>{conv.isMuted ? "Unmute microphone" : "Mute microphone"}</button>
          <button type="button" className="bone-button" onClick={stopTalking}>Switch to typing</button>
        </>
      ) : null}
    </div>
  );
}
