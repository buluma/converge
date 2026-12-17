import { useState } from "react";
import { ModalDialog } from "@/src/components/ModalDialog";

type Command = { label: string; run: () => void };

export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = commands.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  function execute(command: Command) {
    onClose();
    command.run();
  }
  return (
    <ModalDialog open onClose={onClose} labelledBy="commands-title" backdropClassName="commands-backdrop" dialogClassName="commands">
      <h2 id="commands-title">Commands</h2>
      <input aria-label="Find a command" placeholder="Search actions and saved views" value={query}
        onChange={event => { setQuery(event.target.value); setIndex(0); }}
        onKeyDown={event => {
          if (!matches.length) return;
          if (event.key === "Enter") execute(matches[index]);
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
            setIndex(next);
            document.getElementById(`command-${next}`)?.scrollIntoView({ block: "nearest" });
          }
        }} />
      {!matches.length && <p>No matching commands</p>}
      {matches.map((command, i) => (
        <button type="button" key={command.label} id={`command-${i}`} aria-current={index === i}
          onClick={() => execute(command)}>{command.label}</button>
      ))}
    </ModalDialog>
  );
}
