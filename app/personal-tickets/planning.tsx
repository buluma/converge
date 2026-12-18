import { calendarMonth, laneIndex } from "./pages";
import { StatusControl, TicketTitle, type TicketActions } from "./ticket-list";
import { dueText, type Ticket } from "./tickets";

type Props = Pick<TicketActions, "today" | "edit" | "open"> & {
  tickets: Ticket[];
  counts: number[];
  offsets: number[];
  pageSize: number;
  move: (lane: number, offset: number) => void;
};

function Pager({ index, counts, offsets, pageSize, move }: Props & { index: number }) {
  const offset = offsets[index];
  return <>
    {offset > 0 && <button type="button" onClick={() => move(index, Math.max(0, offset - pageSize))}>Previous cards</button>}
    {offset + pageSize < counts[index] && <button type="button" onClick={() => move(index, offset + pageSize)}>More cards</button>}
  </>;
}

export function Board(props: Props) {
  const { tickets, today, edit, open, counts } = props;
  const lanes = ["Open", "In Progress", "Completed"];
  return <div className="pt-board">
    {lanes.map((name, index) => {
      const lane = tickets.filter(ticket => laneIndex(ticket) === index);
      return <section key={name}>
        <h2>{name} · {counts[index]}</h2>
        {lane.map(ticket => <article key={ticket.id}>
          <small>L-{ticket.localIssueNumber} · {ticket.priority || "Normal"} · {dueText(ticket, today)}</small>
          <TicketTitle ticket={ticket} open={open} />
          <StatusControl ticket={ticket} edit={edit} />
        </article>)}
        <Pager {...props} index={index} />
      </section>;
    })}
  </div>;
}

export function Calendar(props: Props & { offset: number; setOffset: (value: number) => void }) {
  const { tickets, today, open, offset, setOffset } = props;
  const month = calendarMonth(today, offset);
  const count = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
  const byDate = new Map<string, Ticket[]>();
  for (const ticket of tickets) {
    const key = ticket.dueDate || "";
    const group = byDate.get(key) || [];
    group.push(ticket);
    byDate.set(key, group);
  }
  return <>
    <div className="pt-line">
      <button type="button" disabled={offset <= -1200} onClick={() => setOffset(offset - 1)}>Previous</button>
      <h2>{month.toLocaleString(undefined, { month: "long", year: "numeric", timeZone: "UTC" })}</h2>
      <button type="button" disabled={offset >= 1200} onClick={() => setOffset(offset + 1)}>Next</button>
      <button type="button" onClick={() => setOffset(0)}>Today</button>
    </div>
    <div className="pt-scroll"><div className="pt-calendar">
      {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(label => <strong key={label}>{label}</strong>)}
      {Array.from({ length: count }, (_, index) => {
        const date = month.toISOString().slice(0, 8) + String(index + 1).padStart(2, "0");
        return <article key={date} data-today={today === date} style={{ gridColumnStart: index ? undefined : (month.getUTCDay() + 6) % 7 + 1 }}>
          <strong>{index + 1}</strong>
          {byDate.get(date)?.map(ticket => <TicketTitle key={ticket.id} ticket={ticket} open={open} />)}
        </article>;
      })}
    </div></div>
    {(props.counts[0] > 0 || byDate.has("")) && <details><summary>Unscheduled ({props.counts[0] || byDate.get("")?.length})</summary>
      {byDate.get("")?.map(ticket => <TicketTitle key={ticket.id} ticket={ticket} open={open} />)}
      <Pager {...props} index={0} />
    </details>}
  </>;
}
