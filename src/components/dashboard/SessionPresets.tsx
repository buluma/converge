import { useFilterPresets } from "@/src/hooks/useFilterPresets";
import type { FilterPreset } from "@/src/types/dashboard";

type Props = Omit<FilterPreset, "id" | "name"> & { onApplyPreset: (preset: FilterPreset) => void };

export function SessionPresets({ statusFilter, priorityFilter, search, showFavoritesOnly, assignedToMe, onApplyPreset }: Props) {
  const { filterPresets, savingPreset, presetNameInput, setPresetNameInput, startSaving, cancelSaving, confirmSaving } = useFilterPresets();
  const save = () => confirmSaving({ statusFilter, priorityFilter, search, showFavoritesOnly, assignedToMe });
  return (
    <div className="session-presets">
      <select aria-label="Session presets" value="" onChange={event => {
        const preset = filterPresets.find(item => item.id === event.target.value);
        if (preset) onApplyPreset(preset);
      }}>
        <option value="">Session presets</option>
        {filterPresets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
      </select>
      {savingPreset ? (
        <form onSubmit={event => { event.preventDefault(); if (presetNameInput.trim()) save(); }}>
          <input aria-label="Preset name" placeholder="Preset name" value={presetNameInput} onChange={event => setPresetNameInput(event.target.value)}
            onKeyDown={event => { if (event.key === "Escape") cancelSaving(); }} />
          <button disabled={!presetNameInput.trim()}>Save</button>
          <button type="button" onClick={cancelSaving}>Cancel</button>
        </form>
      ) : <button type="button" onClick={startSaving}>Save for session</button>}
    </div>
  );
}
