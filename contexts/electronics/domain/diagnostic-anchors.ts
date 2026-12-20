import type { Diagnostic, DiagnosticAnchor } from './solver.js';
export function withDiagnosticAnchors(diagnostic: Diagnostic): Diagnostic {
  if (diagnostic.anchors) return diagnostic;
  const anchors: DiagnosticAnchor[] = [
    ...(diagnostic.componentIds ?? []).map((id) => ({ kind: 'component' as const, id })),
    ...(diagnostic.wireIds ?? []).map((id) => ({ kind: 'wire' as const, id })),
    ...(diagnostic.netIds ?? []).map((id) => ({ kind: 'net' as const, id })),
  ];
  return anchors.length === 0 ? diagnostic : { ...diagnostic, anchors };
}
