"use client";
import { StateNotice } from "@ossuary/skeleton/ui";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main>
      <StateNotice state="error">
        Something went wrong on our side. Please try again, or go back to the lobby.{" "}
        <button type="button" className="bone-button" onClick={reset}>Try again</button> <a href="/">Lobby</a>
      </StateNotice>
    </main>
  );
}
