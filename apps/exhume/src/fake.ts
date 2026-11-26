// The scripted fake for provider=fake runs and tests: fixed fields and no injection signals.
import { createFakeProvider } from "@ossuary/skeleton";

export function fakeProvider() {
  return createFakeProvider(() => ({ kind: "ok", text: JSON.stringify({ data: { title: "A document", summary: "The fake model read it." }, injection_signals: [] }) }));
}
