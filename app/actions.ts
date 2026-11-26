"use server";

import { refresh } from "next/cache";

let saves = 0;

export async function save(_previous: string, _formData: FormData): Promise<string> {
  saves += 1;
  // Refresh the client router so the response carries the re-rendered page,
  // as an app does after a mutation.
  refresh();
  return `Saved ${saves} times.`;
}
