import { useFontPrefs, type FontTarget } from '../../core/composables';
import { track } from '../../client/contracts';

export function useFontSizePref(
  target: FontTarget,
  sourcePanel: 'settings' | 'mobile_settings' = 'settings',
): (value: number | null) => void {
  const { fontPrefs, setFontPref } = useFontPrefs();
  return (value) => {
    const previous = fontPrefs.value[target].size;
    setFontPref(target, { size: value });
    const size = fontPrefs.value[target].size;
    if (size === previous) return;
    track('settings_changed', {
      key: `font-${target}-size`,
      value: size === null ? 'default' : String(size),
      source_panel: sourcePanel,
    });
  };
}
