"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

export interface UseLocalIssueDeleteResult {
  deleting: boolean;
  deleteIssue: () => Promise<void>;
}

interface Options {
  issueId: string;
  t: (key: string) => string;
  onError: (message: string) => void;
}

/**
 * Deletes a local (personal) issue and leaves its page. `deleting` stays true
 * after a successful delete: the page stays mounted during the client-side
 * navigation, and a second click must not send a DELETE for a gone issue.
 */
export function useLocalIssueDelete({ issueId, t, onError }: Options): UseLocalIssueDeleteResult {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  // State updates are async; the ref also stops a second click in the same tick.
  const inFlight = useRef(false);

  async function deleteIssue() {
    if (inFlight.current) return;
    inFlight.current = true;
    setDeleting(true);
    try {
      const res = await fetch(`/api/issues/local/${issueId}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`Delete failed with ${res.status}`);
    } catch {
      inFlight.current = false;
      setDeleting(false);
      onError(t("issues.messages.deleteFailed"));
      return;
    }
    // Replace, not push: Back must not return to the deleted issue.
    router.replace("/");
  }

  return { deleting, deleteIssue };
}
