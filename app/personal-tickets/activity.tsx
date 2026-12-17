import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Activity = {
  journals: { id: string; notes?: string; createdOnRemote: string; details: { name: string; new_value: string }[] }[];
  timeEntries: { id: string; hours: number; spentOn: string; comments?: string }[];
};

export function ActivityPanel({ id, version, onLogged }: { id: string; version: string; onLogged: (version: string) => void }) {
  const router = useRouter();
  const [data, setData] = useState<Activity>();
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/issues/" + encodeURIComponent(id) + "?fresh=1", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Could not load history");
        const result = await response.json();
        if (!controller.signal.aborted) setData(result.issue);
      })
      .catch(() => { if (!controller.signal.aborted) setError("Could not load history"); });
    return () => controller.abort();
  }, [id, revision]);

  return (
    <section className="pt-history">
      <h3>Time and activity</h3>
      <form className="pt-line" onSubmit={async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        setBusy(true);
        setError("");
        try {
          const response = await fetch("/api/issues/local/" + encodeURIComponent(id) + "/time", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ version, hours: Number(values.get("hours")), comments: values.get("comments") }),
          });
          if (response.status === 409) { setError("Ticket changed. Reopen before logging time."); return; }
          if (!response.ok) throw new Error();
          onLogged((await response.json()).updatedAt);
          form.reset();
          refresh(n => n + 1);
          router.refresh();
        } catch { setError("Could not log time"); }
        finally { setBusy(false); }
      }}>
        <input name="hours" aria-label="Hours" placeholder="Hours" type="number" min=".01" step=".01" required />
        <input name="comments" aria-label="Time entry notes" placeholder="Notes" />
        <button disabled={busy}>Log time</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {data?.timeEntries.map(entry => <p key={entry.id}>{new Date(entry.spentOn).toLocaleDateString()} · {entry.hours}h {entry.comments}</p>)}
      {data?.journals.map(entry => <p key={entry.id}>{new Date(entry.createdOnRemote).toLocaleString()} · {entry.notes || entry.details.map(change => change.name + " → " + change.new_value).join(", ")}</p>)}
      {data && !data.journals.length && !data.timeEntries.length && <p>No changes yet.</p>}
    </section>
  );
}
