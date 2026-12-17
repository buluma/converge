import { NextResponse } from "next/server";
import { requireCurrentUser } from "@/src/lib/auth";
import { prisma } from "@/src/lib/db";
import { z } from "zod";
import { trackFailure } from "@/src/lib/telemetry";

const logTimeSchema = z.object({
  hours: z.number().positive(),
  version: z.string().datetime().optional(),
  comments: z.string().optional().nullable(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireCurrentUser();
    const { id } = await params;

    const existing = await prisma.issue.findUnique({
      where: { id },
      select: { id: true, source: true, userId: true },
    });

    if (!existing || existing.source !== "local") {
      return NextResponse.json({ error: "Local issue not found" }, { status: 404 });
    }
    if (existing.userId !== user.id) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await request.json();
    const parsed = logTimeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request", details: parsed.error.flatten() }, { status: 400 });
    }

    const { version, hours, comments } = parsed.data;
    const result = await prisma.$transaction(async tx => {
      const updatedAt = new Date(Math.max(Date.now(), version ? Date.parse(version) + 1 : 0));
      const changed = await tx.issue.updateMany({
        where: { id, userId: user.id, source: "local", updatedAt: version ? new Date(version) : undefined },
        data: { updatedAt, lastActivityAt: new Date(), lastActivityType: "time_logged" },
      });
      if (!changed.count) return null;
      const entry = await tx.timeEntry.create({
        data: {
          issueId: id, userId: user.id, hours, comments: comments ?? null,
          spentOn: new Date(), activityId: 31, activityName: "Development",
        },
      });
      return { entry, updatedAt };
    });
    if (!result) return NextResponse.json({ error: "Ticket changed. Reload before logging time." }, { status: 409 });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    trackFailure({ event: "issues.local.time.failed", error, metricName: "issues_local_time_failed" });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to log time" },
      { status: 500 }
    );
  }
}
