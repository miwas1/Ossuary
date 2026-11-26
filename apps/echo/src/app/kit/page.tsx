import { Showcase } from "./showcase.tsx";

export const metadata = { title: "UI kit · Echo" };

export default function KitPage() {
  return (
    <main>
      <h1>The Ossuary UI kit</h1>
      <p>Every component, in both costumes. Each control works by keyboard, and motion stops when your system asks for reduced motion.</p>
      <Showcase costume="crypt" />
      <Showcase costume="seance" />
    </main>
  );
}
