"use client";

export default function PersonalTicketsError({ retry }: { retry: () => void }) {
  return <main className="dashboard queue-dashboard">
    <p role="alert">Could not load your personal tickets.</p>
    <button type="button" onClick={retry}>Retry</button>
  </main>;
}
