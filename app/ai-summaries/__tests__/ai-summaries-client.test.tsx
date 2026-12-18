import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { AiSummariesClient } from "../ai-summaries-client";

type SummaryData = Parameters<typeof AiSummariesClient>[0]["summaries"][number];

function makeSummary(overrides: Partial<SummaryData>): SummaryData {
  return {
    id: "summary-1",
    summary: JSON.stringify({ summary: "Short summary", keyPoints: [], actionItems: [], confidence: 0.7 }),
    model: "gpt-test-model",
    provider: null,
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    totalDuration: null,
    loadDuration: null,
    promptEvalCount: null,
    promptEvalDuration: null,
    evalCount: null,
    evalDuration: null,
    issue: {
      id: "issue-1",
      redmineIssueId: 101,
      localIssueNumber: null,
      redmineBaseUrl: "https://redmine.example.test",
      subject: "Ticket",
      statusName: "Feedback",
      priority: "Normal",
      projectName: "Ops",
      assignedToName: null,
    },
    ...overrides,
  };
}

describe("AiSummariesClient", () => {
  it("shows the provider that produced a summary", () => {
    render(<AiSummariesClient summaries={[makeSummary({ provider: "cliproxyapi" })]} />);

    expect(screen.getByText("CLIProxyAPI")).toBeInTheDocument();
  });

  it("shows no provider for summaries saved before it was recorded", () => {
    const { container } = render(<AiSummariesClient summaries={[makeSummary({ provider: null })]} />);

    expect(container.querySelector(".summary-provider")).toBeNull();
  });
});
