import { useI18n } from "@/src/components/I18nProvider";
import { useFilterPresets } from "@/src/hooks/useFilterPresets";
import type { FilterPreset } from "@/src/types/dashboard";

type Props = Omit<FilterPreset, "id" | "name"> & { onApplyPreset: (preset: FilterPreset) => void };

export function SessionPresets({ statusFilter, priorityFilter, search, showFavoritesOnly, assignedToMe, onApplyPreset }: Props) {
  const { t } = useI18n();
  const { filterPresets, savingPreset, presetNameInput, setPresetNameInput, startSaving, cancelSaving, confirmSaving } = useFilterPresets();
  const save = () => confirmSaving({ statusFilter, priorityFilter, search, showFavoritesOnly, assignedToMe });
  return (
    <div className="session-presets">
      <select aria-label={t("savedViews.sessionPresets", "Session presets")} value="" onChange={event => {
        const preset = filterPresets.find(item => item.id === event.target.value);
        if (preset) onApplyPreset(preset);
      }}>
        <option value="">{t("savedViews.sessionPresets", "Session presets")}</option>
        {filterPresets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
      </select>
      {savingPreset ? (
        <form onSubmit={event => { event.preventDefault(); if (presetNameInput.trim()) save(); }}>
          <input aria-label={t("savedViews.presetName", "Preset name")} placeholder={t("savedViews.presetName", "Preset name")} value={presetNameInput} onChange={event => setPresetNameInput(event.target.value)}
            onKeyDown={event => { if (event.key === "Escape") cancelSaving(); }} />
          <button disabled={!presetNameInput.trim()}>{t("common.save", "Save")}</button>
          <button type="button" onClick={cancelSaving}>{t("common.cancel", "Cancel")}</button>
        </form>
      ) : <button type="button" onClick={startSaving}>{t("savedViews.saveForSession", "Save for session")}</button>}
    </div>
  );
}
