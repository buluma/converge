import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/src/components/I18nProvider";

type Ticket = { redmineIssueId: number; subject: string };
type Props = {
  value: string; change: (value: string) => void; submit: () => void;
  stop?: () => void; busy: boolean; model?: string; attachment?: string; remove: () => void;
};

export function Composer({ value, change, submit, stop, busy, model, attachment, remove }: Props) {
  const { t } = useI18n();
  const editor = useRef<HTMLTextAreaElement>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [index, setIndex] = useState(-1);
  const prefix = value.match(/(?:^|\s)#(\d{0,9})$/)?.[1];
  useEffect(() => {
    const input = editor.current!;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
    if (value && !busy) input.focus();
  }, [value, busy]);
  useEffect(() => {
    if (prefix === undefined) return;
    const abort = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const response = await fetch("/api/chat?tickets=" + prefix, { signal: abort.signal });
        if (response.ok) {
          const data = await response.json();
          if (!abort.signal.aborted) { setTickets(data.tickets); setIndex(-1); }
        }
      } catch {
        if (!abort.signal.aborted) setTickets([]);
      }
    }, 160);
    return () => { clearTimeout(timeout); abort.abort(); };
  }, [prefix]);
  const choose = (ticket: Ticket) => {
    change(value.replace(/#\d*$/, "#" + ticket.redmineIssueId + " "));
    setTickets([]);
  };
  const visible = prefix !== undefined && tickets.length > 0;
  return <form className="assistant-composer" onSubmit={e => { e.preventDefault(); submit(); }}>
    {visible && <div className="ticket-menu" role="listbox" aria-label={t("chat.search")}>
      {tickets.map((ticket, i) => <button key={ticket.redmineIssueId} type="button" role="option" aria-selected={index === i}
        onClick={() => choose(ticket)}>#{ticket.redmineIssueId} · {ticket.subject}</button>)}
    </div>}
    {attachment && <button type="button" onClick={remove}>{attachment} ×</button>}
    <div className="composer-row">
      <textarea ref={editor} aria-label={t("chat.placeholder")} placeholder={t("chat.placeholder")} rows={1}
        maxLength={11900} value={value} onChange={e => { setTickets([]); change(e.target.value); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (visible && ["ArrowDown", "ArrowUp"].includes(e.key)) {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setIndex(index < 0 ? (step > 0 ? 0 : tickets.length - 1) : (index + step + tickets.length) % tickets.length);
          } else if (e.key === "Escape") setTickets([]);
          else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (visible && index >= 0) choose(tickets[index]); else submit();
          }
        }} />
      {stop ? <button type="button" onClick={stop}>{t("chat.stop")}</button> :
        <button className="assistant-primary" type="submit" disabled={!value.trim() || busy}>{t("chat.send")}</button>}
    </div>
    <div className="turn-meta"><span>{model}</span><span>{t("chat.hint")}</span></div>
  </form>;
}
