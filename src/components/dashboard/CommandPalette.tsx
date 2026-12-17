import { useState } from "react";
import { ModalDialog } from "@/src/components/ModalDialog";
import { useI18n } from "@/src/components/I18nProvider";

type Command = { label: string; run: () => void };

export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = commands.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  // `commands` comes from the parent and can shrink while the palette is open
  // (a saved view deleted elsewhere), so keep the cursor inside the list.
  const current = Math.min(index, matches.length - 1);
  function execute(command: Command) {
    onClose();
    command.run();
  }
  return (
    <ModalDialog open onClose={onClose} labelledBy="commands-title" backdropClassName="commands-backdrop" dialogClassName="commands">
      <h2 id="commands-title">{t("commands.title", "Commands")}</h2>
      <input aria-label={t("commands.find", "Find a command")} placeholder={t("commands.placeholder", "Search actions and saved views")} value={query}
        onChange={event => { setQuery(event.target.value); setIndex(0); }}
        onKeyDown={event => {
          if (!matches.length) return;
          if (event.key === "Enter") execute(matches[current]);
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const next = (current + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
            setIndex(next);
            document.getElementById(`command-${next}`)?.scrollIntoView({ block: "nearest" });
          }
        }} />
      {!matches.length && <p>{t("commands.none", "No matching commands")}</p>}
      {matches.map((command, i) => (
        <button type="button" key={command.label} id={`command-${i}`} aria-current={current === i}
          onClick={() => execute(command)}>{command.label}</button>
      ))}
    </ModalDialog>
  );
}
