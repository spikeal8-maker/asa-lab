import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const editor = readFileSync(new URL('../RobotFieldEditor.tsx', import.meta.url), 'utf8');
const stylesheet = readFileSync(new URL('../robotics.css', import.meta.url), 'utf8');

describe('ROBOTICS-FIELD-DOCK-001 source invariants', () => {
  it('reuses exactly one inspector and one field settings component', () => {
    expect(editor.split('<RobotObjectInspector').length - 1).toBe(1);
    expect(editor.split('<RobotFieldSettings').length - 1).toBe(1);
    expect(editor).not.toContain('robotics-field-object-flyout');
    expect(editor).not.toContain('objectFlyout');
  });

  it('keeps objects and track tools reachable through their own tabs and exposes selected properties', () => {
    expect(editor).toContain('data-dock-tab="objects"');
    expect(editor).toContain('aria-label="Предметы"');
    expect(editor).toContain('data-dock-tab="tracks"');
    expect(editor).toContain('data-dock-tab="properties"');
    expect(editor).toContain('data-dock-tab="field"');
    expect(editor).toContain('aria-label="Настройки поля"');
    expect(editor).toContain("hidden={dockTab !== 'objects' && dockTab !== 'tracks'}");
    expect(editor).toContain("hidden={dockTab !== 'properties'}");
    expect(editor).toContain('aria-label="Закрыть панель поля"');
    expect(editor).toContain("open={dockTab === 'field' || fieldSettingsOpen}");
  });

  it('uses the desktop inspector, tablet drawer and collapsible Studio phone catalogue', () => {
    expect(stylesheet).toContain('ROBOTICS-FIELD-DOCK-001');
    expect(stylesheet).toContain('grid-template-columns: minmax(0, 1fr) 300px');
    expect(stylesheet).toContain('@media (max-width: 1279px)');
    expect(editor).toContain('aria-controls="robotics-field-dock-content"');
    expect(editor).toContain("node?.toggleAttribute('inert', Boolean(mobileDock?.collapsed))");
    expect(editor).toContain(
      "if (window.matchMedia('(max-width: 1279px)').matches) closeProperties()",
    );
  });

  it('retains the existing camera and document commit mechanisms', () => {
    expect(editor).toContain('const cameraControl = useFieldCamera(');
    expect(editor).toContain('if (!onCommit(parsed.world, change))');
    expect(editor).toContain("current.key === 'robot' ? 'robot' : 'edit'");
    expect(editor).toContain("commit(next, 'replace')");
    expect(editor).toContain('exportRoboticsField(savedWorld ?? world)');
    expect(editor).toContain('onClick={onUndo}');
  });
});

describe('Compact Field controls', () => {
  it('keeps one camera and zoom group outside the secondary tools scroller', () => {
    expect(editor.match(/aria-label="Инструменты поля"/g)).toHaveLength(1);
    expect(editor.match(/aria-label="Камера поля"/g)).toHaveLength(1);
    const primary = editor.split('className="robotics-field-toolbar-primary"')[1]!;
    const [cameraZoom, secondary] = primary.split('className="robotics-field-toolbar-scroll"');
    expect(cameraZoom).toContain('onClick={() => changeFieldView(id)}');
    expect(cameraZoom).toContain('onClick={() => stepZoom(-1)}');
    expect(cameraZoom).toContain('aria-label="Масштаб поля"');
    expect(cameraZoom).toContain('onClick={() => stepZoom(1)}');
    expect(secondary).toContain('aria-label="Показать поле целиком"');
    expect(secondary).not.toContain('onClick={() => stepZoom(');
  });

  it('removes the frame from the spatial Side ruler only', () => {
    expect(stylesheet).toMatch(
      /\.robotics-field-spatial\[data-field-view='side'\] \.robotics-side-scale \{[^}]*border-radius: 0;[^}]*background: transparent;/,
    );
    expect(stylesheet).toMatch(/\.robotics-side-scale \{[^}]*background: #20343cdb;/);
  });
});
