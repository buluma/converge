import { redirect } from "next/navigation";
import { getSessionUserId } from "@/src/lib/session";
import { PersonalTicketsDashboard } from "../heimdall/personal-tickets-activity";
import "./personal.css";

export const runtime = "nodejs";

export default async function PersonalTicketsPage() {
  const userId = await getSessionUserId();
  if (!userId) {
    redirect("/");
  }

  return (
    <main className="dashboard queue-dashboard personal">
      <PersonalTicketsDashboard />
    </main>
  );
}
