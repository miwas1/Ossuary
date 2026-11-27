"use client";
// Whether talking is possible here: the browser must have a microphone API, and the server must have voice set up.
// It asks /api/voice/status, which reads the server's settings and calls nobody: a signed URL is fetched only when a
// student presses "Start talking" in a running practice (D-168).
import { useEffect, useState } from "react";

export function useVoiceAvailability(): { available: boolean } {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    const hasMic = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
    if (!hasMic) return;
    fetch("/api/voice/status", { method: "GET" })
      .then((res) => (res.ok ? (res.json() as Promise<{ available?: boolean }>) : { available: false }))
      .then(
        (body) => live && setAvailable(body.available === true),
        () => live && setAvailable(false),
      );
    return () => {
      live = false;
    };
  }, []);
  return { available };
}
