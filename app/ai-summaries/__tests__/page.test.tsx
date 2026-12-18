import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const mockRequireCurrentUser = vi.fn();
const mockAiSummaryFindMany = vi.fn();
const mockAiChatMessageFindMany = vi.fn();

vi.mock("@/src/lib/auth", () => ({ requireCurrentUser: mockRequireCurrentUser }));
vi.mock("@/src/lib/db", () => ({
  prisma: {
    aiSummary: { findMany: mockAiSummaryFindMany },
    aiChatMessage: { findMany: mockAiChatMessageFindMany },
  },
}));
vi.mock("@/app/ai-summaries/ai-summaries-client", () => ({ AiSummariesClient: () => null }));
vi.mock("@/app/ai-summaries/ai-chat-history-client", () => ({ AiChatHistoryClient: () => null }));
vi.mock("@/app/ai-summaries/ai-summaries-header", () => ({ AiSummariesHeader: () => null }));
vi.mock("@/src/components/reports/charts", () => ({ StatCard: () => null }));

const issue = {
  id: "issue-1",
  redmineIssueId: 101,
  localIssueNumber: null,
  redmineBaseUrl: "https://redmine.example.test",
  subject: "Ticket",
  statusName: "Feedback",
  priority: "Normal",
  projectName: "Ops",
  assignedToName: null,
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
};

function summary(id: string, model: string, provider: string | null) {
  return {
    id,
    summary: "{}",
    model,
    provider,
    totalDuration: null,
    loadDuration: null,
    promptEvalCount: null,
    promptEvalDuration: null,
    evalCount: null,
    evalDuration: null,
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    issue,
  };
}

function modelRow(model: string): HTMLElement {
  const row = screen.getByText(model, { exact: false }).closest(".ai-model-row");
  if (!(row instanceof HTMLElement)) throw new Error(`No model row for ${model}`);
  return row;
}

describe("AI summaries page model usage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireCurrentUser.mockResolvedValue({ id: "user-1" });
  });

  it("names the provider behind each model and flags rows saved before it was recorded", async () => {
    mockAiSummaryFindMany.mockResolvedValue([
      summary("s1", "gpt-test-model", "cliproxyapi"),
      summary("s2", "openai/gpt-oss-120b:free", null),
      summary("s3", "openai/gpt-oss-120b:free", "openrouter"),
    ]);
    mockAiChatMessageFindMany.mockResolvedValue([
      {
        id: "m1",
        role: "assistant",
        content: "hi",
        model: "llama-test-model",
        provider: "ollama",
        promptEvalCount: null,
        evalCount: null,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        issue: null,
      },
    ]);

    const { default: AiSummariesPage } = await import("@/app/ai-summaries/page");
    render(await AiSummariesPage());

    expect(modelRow("gpt-test-model")).toHaveTextContent("CLIProxyAPI");
    expect(modelRow("llama-test-model")).toHaveTextContent("Ollama");
    const legacyRow = modelRow("openai/gpt-oss-120b:free");
    expect(legacyRow).toHaveTextContent("OpenRouter");
    expect(legacyRow).toHaveTextContent("Provider not recorded");
  });
});
