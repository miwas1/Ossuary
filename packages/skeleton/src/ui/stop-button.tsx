"use client";
// A way out for running work (UX-05).
import { useState } from "react";

export function StopButton({ onStop, running = true, label = "Stop" }: { onStop?: () => void | Promise<void>; running?: boolean; label?: string }) {
  const [stopped, setStopped] = useState(!running);
  return (
    <span data-bone="stop-button" aria-live="polite">
      {stopped ? (
        <span role="status">Stopped.</span>
      ) : (
        <button
          type="button"
          className="bone-button"
          data-variant="danger"
          onClick={() => {
            setStopped(true);
            void onStop?.();
          }}
        >
          <span aria-hidden="true">■</span> {label}
        </button>
      )}
    </span>
  );
}
