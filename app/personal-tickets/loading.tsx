import { SkeletonTable } from "@/src/components/SkeletonTable";

export default function Loading() {
  return <main className="dashboard queue-dashboard" aria-busy="true">
    <h1>Loading personal tickets…</h1>
    <table><tbody><SkeletonTable rows={8} columns={6} /></tbody></table>
  </main>;
}
