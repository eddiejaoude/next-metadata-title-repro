"use client";

import { useActionState } from "react";
import { save } from "./actions";

export function SaveForm() {
  const [status, formAction, pending] = useActionState(save, "");
  return (
    <form action={formAction}>
      <button type="submit" disabled={pending}>
        Save
      </button>
      <p id="status" role="status">
        {status}
      </p>
    </form>
  );
}
