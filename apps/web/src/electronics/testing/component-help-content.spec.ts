import { describe, expect, it } from 'vitest';
import { componentHelpSections } from '../component-help-content';

it.each([1, 2])(
  'uses the selected chemistry for a %i-cell holder without changing other sources',
  (n) => {
    const id = 'battery-holder-aa-' + n;
    const lithium = componentHelpSections('source', '', id, { lithiumVoltage: 3.7 * n });
    expect(lithium[0]?.text).toContain(n + ' × 18650');
    expect(lithium[0]?.text).toContain(n === 1 ? '3,7 В' : '7,4 В');
    expect(lithium[0]?.text).not.toContain('AA');
    const aa = componentHelpSections('source', '', id);
    expect(aa[0]?.text).toContain(n === 1 ? '1,5 В' : '3 В');
    expect(aa[0]?.text).toContain(n + ' × AA');
    expect(aa.slice(1)).toEqual(lithium.slice(1));
  },
);

describe('button and switch help content', () => {
  it('explains the four-pin momentary button without implying a latching state', () => {
    const text = componentHelpSections('button', 'Кнопка', 'button-tactile-6mm')
      .map((section) => section.text)
      .join(' ');

    expect(text).toContain('четырьмя физическими выводами');
    expect(text).toContain('После отпускания цепь снова размыкается');
    expect(text).toContain('не создаёт сохранение проекта');
  });

  it('explains that an SPDT selects exactly one throw', () => {
    const text = componentHelpSections('switch', 'Переключатель', 'switch-spdt')
      .map((section) => section.text)
      .join(' ');

    expect(text).toContain('ровно с одним выводом');
    expect(text).toContain('одновременного соединения обоих выводов модель не создаёт');
    expect(text).toContain('без изменения проводов');
  });
});
