/** Settings' Colors section: the text's, the background's, then the overrides of the text's. */
import { percent, type SectionContext, type SectionLoader } from '../settings-rows';

export function buildColorsSection({ rows }: SectionContext): SectionLoader {
  const colors = rows.addGroup('colors', 'Colors');
  rows.addColorPicker(colors, 'defaultTextColor', 'Default text color');
  rows.addColorPicker(colors, 'backgroundColor', 'Background color');
  const overrides = rows.addSection(colors, 'Color override');
  rows.addSlider(overrides, 'overrideTemperature', 'Temperature', -100, 100, 1, (v) => (v / 100).toFixed(2), 100);
  rows.addSlider(overrides, 'overrideSaturation', 'Saturation', -100, 100, 1, percent);
  rows.addSlider(overrides, 'overrideBrightnessLevel', 'Brightness', 0, 100, 1, percent);
  rows.addSlider(overrides, 'overrideContrast', 'Contrast', -100, 100, 1, percent);
  return (settings) => {
    rows.setColor('backgroundColor', settings.backgroundColor);
    rows.setColor('defaultTextColor', settings.defaultTextColor);
  };
}
