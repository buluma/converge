import { useEffect, useState } from "react";
import { formatProviderLabel } from "@/src/lib/llm-provider/labels";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { useI18n } from "@/src/components/I18nProvider";
import type { Message, Source } from "@/src/lib/assistant/history";

// Operate on Markdown text nodes so examples, URLs and code stay untouched.
type Node = { type: string; value?: string; children?: Node[]; url?: string };
function linkTickets() {
  function visit(node: Node) {
    if (!node.children || ["link", "linkReference", "code", "inlineCode"].includes(node.type)) return;
    node.children = node.children.flatMap(child => {
      if (child.type !== "text" || !child.value) {
        visit(child);
        return [child];
      }
      return child.value.split(/(#[1-9]\d*\b)/g).map(value => {
        const text = { type: "text", value };
        return /^#\d+$/.test(value) ? { type: "link", url: "/issues/" + value.slice(1), children: [text] } : text;
      });
    });
  }
  return visit;
}

function Citation({ source }: { source: Source }) {
  const body = <><strong>{source.label}</strong> {source.description}</>;
  return source.href ? <a href={source.href} target="_blank" rel="noopener noreferrer">{body}</a> : <span>{body}</span>;
}

type Decision = "confirm" | "cancel" | "edit";
export function Answer({ message, busy, decide, retry, copy }: {
  message: Message; busy: boolean; decide: (decision: Decision) => void; retry?: () => void; copy: () => void;
}) {
  const { t } = useI18n();
  const details = message.details;
  const [elapsed, setElapsed] = useState<string>();
  const { actionState, expiresAt } = message;
  useEffect(() => {
    if (!expiresAt || (actionState !== "pending" && actionState !== "executing")) return;
    const timer = setTimeout(() => setElapsed(expiresAt), Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [actionState, expiresAt]);
  const expired = expiresAt && elapsed === expiresAt;
  const state = expired && actionState === "pending" ? "expired"
    : expired && actionState === "executing" ? "unknown" : actionState;
  return <article className={"assistant-turn " + message.role}>
    <div className="turn-meta">
      <strong>{t(message.role === "user" ? "chat.roleYou" : "chat.roleAi")}</strong>
      {message.createdAt && <time suppressHydrationWarning>{new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>}
      {message.model && <span>{details?.fallback && t("chat.fallback") + " · "}{details?.provider && formatProviderLabel(details.provider) + " · "}{message.model}</span>}
      {details?.duration != null && <span>{(details.duration / 1000).toFixed(1)}s</span>}
      {details?.tokens && <span>{details.tokens} tokens</span>}
    </div>
    {message.role === "user" ? <div className="question">{message.content}</div> :
      <div className="markdown">
        <ReactMarkdown skipHtml remarkPlugins={[remarkGfm, linkTickets]} rehypePlugins={[[rehypeHighlight, { ignoreMissing: true }]]}
          components={{ img: () => null, a: ({ href, children }) =>
            href && /^(https?:\/\/|\/issues\/\d+$)/.test(href)
              ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</> }}>
          {message.content}
        </ReactMarkdown>
      </div>}
    {!!details?.sources?.length && <details className="assistant-sources">
      <summary>{t("chat.sources")} · {details.sources.length}</summary>
      {details.sources.map(source => <Citation key={source.label} source={source} />)}
    </details>}
    {!!details?.activity?.length && <details open={details.activity.some(a => !a.success)}>
      <summary>{t("chat.activity")} · {details.activity.length}</summary>
      {details.activity.map((item, i) => <div key={i}>{item.success ? "✓" : "×"} {item.name.replaceAll("_", " ")} {item.ticket} {item.error}</div>)}
    </details>}
    {state && details?.actions && <section className="assistant-proposal">
      <strong>{t("chat." + state)}</strong>
      {details.actions.map((a, index) => {
        const outcome = details.activity?.find(item => item.id === a.id);
        return <div key={index}>
          <h4>{a.name.replaceAll("_", " ")} · <Citation source={a.ticket} /></h4>
          {outcome && <strong>{t(outcome.success ? "chat.succeeded" : "chat.failed")}</strong>}
          <dl>{a.changes.map((change, i) => <div key={i}>
            <dt>{change.field}</dt><dd>{change.before && <>{change.before} → </>}{change.after}</dd>
          </div>)}</dl>
        </div>;
      })}
      {state === "pending" && <div className="turn-meta">
        <button disabled={busy} onClick={() => decide("cancel")}>{t("chat.reject")}</button>
        <button disabled={busy} onClick={() => decide("edit")}>{t("chat.edit")}</button>
        <button className="assistant-primary" disabled={busy} onClick={() => decide("confirm")}>{t("chat.confirm")}</button>
      </div>}
    </section>}
    {message.role === "assistant" && <div className="turn-meta">
      <button onClick={copy}>{t("chat.copy")}</button>
      {retry && !state && <button disabled={busy} onClick={retry}>{t("chat.regenerate")}</button>}
    </div>}
  </article>;
}
