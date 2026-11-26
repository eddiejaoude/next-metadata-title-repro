import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { RefreshButton } from "./refresh-button";
import { SaveForm } from "./save-form";

// Static metadata: the title is the same on every render.
export const metadata: Metadata = {
  title: "Static title",
};

// Part of the page renders per request, as any page that reads the session does.
async function RenderedAt() {
  await connection();
  return <p id="rendered-at">Rendered at {new Date().toISOString()}</p>;
}

export default function Page() {
  return (
    <main>
      <h1>Metadata title repro</h1>
      <Suspense fallback={<p>Rendering</p>}>
        <RenderedAt />
      </Suspense>
      <SaveForm />
      <RefreshButton />
    </main>
  );
}
