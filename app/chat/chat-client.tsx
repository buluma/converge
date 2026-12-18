"use client";

import { useState, useRef, useEffect } from "react";
import { useI18n } from "@/src/components/I18nProvider";
import type { Message } from "@/src/lib/assistant/history";
import { Answer } from "./answer";
import { ChatHeader } from "./chat-header";
import { actionDeadline } from "@/src/lib/assistant/deadline";
import { Composer } from "./composer";

type Thread = { id: string; title: string };
type Props = {
  initialMessages?: Message[]; initialThreads?: Thread[]; initialThread?: string;
  connected?: boolean; canWrite?: boolean; canViewLogs?: boolean; hasTime?: boolean;
  model?: string; attachment?: string;
};
type Event = { thread?: string; message?: Message; step?: string; delta?: string; error?: string };

async function receive(response: Response, handle: (event: Event) => void) {
  if (!response.ok || !response.headers?.get("content-type")?.includes("ndjson") || !response.body) {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    handle(data);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) if (line) handle(JSON.parse(line));
    if (done) break;
  }
}

const icons = {
  search: "M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  review: "M12 7v5l4 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  inspect: "M4 3h16v18H4z M8 8h8M8 12h8M8 16h5",
  log: "M12 5v14M5 12h14",
  logs: "M2 12h5l3-8 4 16 3-8h5",
};

export function ChatInterface({ initialMessages = [], initialThreads = [], initialThread, connected = true,
  canWrite, canViewLogs, hasTime, model, attachment: initialAttachment }: Props) {
  const { t } = useI18n();
  const [messages, setMessages] = useState(initialMessages);
  const [thread, setThread] = useState(initialThread);
  const [threads, setThreads] = useState(initialThreads);
  const [attachment, setAttachment] = useState(initialAttachment);
  const [search, setSearch] = useState("");
  const [input, setInput] = useState(initialAttachment ? t("chat.investigate") : "");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const history = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (feed.current && follow.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [messages, draft, status]);
  useEffect(() => () => controller.current?.abort(), []);

  function select(id?: string) {
    setThread(id);
    window.history.replaceState(null, "", id ? "/chat?thread=" + encodeURIComponent(id) : "/chat?thread=");
  }

  function reset() {
    select();
    setMessages([]); setAttachment(""); setInput(""); setError(""); setStatus("");
    history.current?.close();
  }

  async function removeThread(id: string) {
    if (!window.confirm(t("chat.deleteConfirm"))) return;
    try {
      const result = await fetch("/api/chat?thread=" + encodeURIComponent(id), { method: "DELETE" });
      if (!result.ok) throw new Error();
      setThreads(prev => prev.filter(item => item.id !== id));
      if (thread === id) reset();
    } catch { history.current?.close(); setError(t("chat.errorGeneral")); }
  }

  // `regenerate` is the answer to replace: its saved question is resent as-is and no new question is added.
  async function send(question: string, regenerate?: Message) {
    if (!question.trim() || busy || controller.current) return;
    const content = regenerate ? question : (attachment ? "[" + attachment + "] " : "") + question.trim();
    const abort = new AbortController();
    controller.current = abort;
    follow.current = true;
    const asked = crypto.randomUUID();
    if (!regenerate) {
      setMessages(prev => [...prev, { id: asked, role: "user", content, createdAt: new Date().toISOString() }]);
      setInput(""); setAttachment("");
    }
    setBusy(true); setError(""); setStatus(t("chat.typing"));
    try {
      const response = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        body: JSON.stringify({ thread, ...(regenerate ? { regenerate: true } : {}), messages: [{ role: "user", content }] }),
        signal: abort.signal,
      });
      let complete = false;
      await receive(response, event => {
        if (event.error) throw new Error(event.error);
        if (event.thread) {
          const id = event.thread;
          select(id);
          setThreads(prev => [prev.find(item => item.id === id) ?? { id, title: content.slice(0, 72) }, ...prev.filter(item => item.id !== id)]);
        }
        if (event.step) { setStatus(event.step.replaceAll("_", " ")); setDraft(""); }
        if (event.delta) { setStatus(""); setDraft(prev => prev + event.delta); }
        if (event.message) {
          complete = true;
          const answer = { ...event.message, id: event.message.id ?? crypto.randomUUID(), role: "assistant" as const };
          setMessages(prev => regenerate ? prev.map(m => m.id === regenerate.id ? answer : m) : [...prev, answer]);
        }
      });
      if (!complete) throw new Error(t("chat.errorResponse"));
    } catch (err) {
      if (!abort.signal.aborted) setError(err instanceof Error && !(err instanceof TypeError) ? err.message : t("chat.errorGeneral"));
      // The question goes back to the editor; resending it reuses any copy the server already saved.
      if (!regenerate) {
        setMessages(prev => prev.filter(m => m.id !== asked));
        setInput(prev => prev || content);
      }
    } finally {
      controller.current = null;
      setBusy(false); setDraft(""); setStatus("");
    }
  }

  async function decide(message: Message, decision: "confirm" | "cancel" | "edit") {
    if (busy) return;
    const replace = (value: Message) => setMessages(prev => prev.map(m => m.id === message.id ? value : m));
    setBusy(true); setError(""); setStatus("");
    replace({ ...message, actionState: decision === "confirm" ? "executing" : "cancelling",
      expiresAt: actionDeadline().toISOString() });
    try {
      const response = await fetch("/api/chat/execute-tools", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: message.id, decision: decision === "edit" ? "cancel" : decision }),
      });
      const data = await response.json();
      if (response.status === 409 && data.message) {
        replace(data.message);
        return;
      }
      if (!response.ok) throw new Error(data.error);
      replace(data.message);
      if (decision === "edit") setInput(message.details?.actions?.map(a =>
        a.name.replaceAll("_", " ") + " " + a.ticket.label + " " + a.changes.map(c => c.field + " " + c.after).join(", ")).join("\n") ?? "");
    } catch (err) {
      replace({ ...message, actionState: "unknown" });
      setError(err instanceof Error && !(err instanceof TypeError) ? err.message : t("chat.unknown"));
    } finally { setBusy(false); }
  }

  const suggestions = { search: connected, inspect: connected, review: hasTime, log: canWrite, logs: canViewLogs };
  return <div className="assistant-shell">
    <ChatHeader busy={busy} onReset={reset} onHistory={() => history.current?.showModal()} />
    <dialog ref={history} className="assistant-history" aria-label={t("chat.history")}>
      <div className="turn-meta"><strong>{t("chat.history")}</strong><button onClick={() => history.current?.close()}>{t("chat.close")}</button></div>
      <input type="search" aria-label={t("chat.history")} placeholder={t("chat.find")} value={search} onChange={e => setSearch(e.target.value)} />
      {threads.filter(item => item.title.toLowerCase().includes(search.toLowerCase())).map(item =>
        <div key={item.id}><a href={"/chat?thread=" + encodeURIComponent(item.id)}>{item.title}</a>
          <button onClick={() => removeThread(item.id)}>{t("chat.delete")}</button></div>)}
    </dialog>
    <div className="assistant-feed" ref={feed} onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    }}>
      <section className="assistant-welcome" hidden={!!messages.length}>
        <h2>{t("chat.welcomeTitle")}</h2>
        <p>{t(connected ? "chat.desc" : "chat.disconnected")}</p>
        <div className="assistant-prompts">
          {(Object.keys(icons) as (keyof typeof icons)[]).filter(key => suggestions[key]).map(key =>
            <button key={key} onClick={() => setInput(t("chat." + key + "Prompt"))}>
              <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[key]} /></svg>
              <strong>{t("chat." + key)}</strong><span>{t("chat." + key + "Prompt")}</span>
            </button>)}
        </div>
        {canWrite && <p>{t("chat.welcomeFooter")}</p>}
      </section>
      {messages.map((message, i) => <Answer key={message.id} message={message} busy={busy}
        copy={async () => {
          try { await navigator.clipboard.writeText(message.content); setStatus(t("chat.copied")); }
          catch { setError(t("chat.copyFailed")); }
        }}
        decide={decision => decide(message, decision)}
        retry={i === messages.length - 1 && messages[i - 1]?.role === "user" ? () => send(messages[i - 1].content, message) : undefined} />)}
      {draft && <div className="assistant-turn question">{draft}</div>}
      <div role="status">{status}</div>
      {error && <div role="alert">{error}</div>}
    </div>
    <Composer value={input} change={setInput} submit={() => send(input)} busy={busy}
      stop={busy && status !== "" || draft ? () => controller.current?.abort() : undefined}
      model={model} attachment={attachment} remove={() => setAttachment("")} />
  </div>;
}
