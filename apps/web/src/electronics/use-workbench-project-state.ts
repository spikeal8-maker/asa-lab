import { switchSelectedTerminal } from '@asa-lab/electronics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newClientId } from '../client-id';
import { createSimulationReadiness } from './simulation-startup-budget';
import { useReportProjectSaveEvidence } from '../modules/project-save-evidence';
import {
  api,
  type Project,
  type ProjectVersion,
  type SchematicDocument,
  type SolveResult,
} from '../api';
import { cloneJson } from './workbench-geometry';
import { catalogEntry } from './component-catalog';
import { defaultProductionType, productionBreadboard } from './production-manifest-adapter';
import { snapComponentToBreadboard } from './workbench-document';
import type { HistoryState } from './workbench-model';
import {
  WorkbenchAutosaveScheduler,
  AUTOSAVE_INTERVAL_MS,
  draftSaveStatus,
  transientSaveRetryDelay,
} from './workbench-autosave';

import {
  confirmsDocument,
  electronicsDocumentPayloadsEqual,
  electronicsDocumentsEqual,
  mergeElectronicsDocuments,
} from './electronics-document-merge';
import type { EditorPersistenceIssue } from '../components/editor-chrome/EditorPersistenceIndicator';
import { createElectronicsProjectRecovery } from './electronics-project-recovery';
import { repairElectronicsDocumentIdentifiers } from './electronics-document-repair';

export type SimulationRuntimeStatus =
  'stopped' | 'validating' | 'starting' | 'running' | 'stopping';

const MAX_CONFLICT_REBASES = 3;

interface PersistenceScope {
  readonly projectId: string;
  readonly userId: string;
  readonly identityKind: 'account' | 'seat';
  active: boolean;
  detachedRequested: boolean;
  blocked: boolean;
  conflictRebases: number;
  conflictRetryAt: number | null;
  confirmed: { revision: number; document: SchematicDocument } | null;
  copy?: { key: string; title: string; document: SchematicDocument };
  rejection?: number | undefined;
}

function createPersistenceScope(
  projectId: string,
  userId: string,
  identityKind: 'account' | 'seat',
): PersistenceScope {
  return {
    projectId,
    userId,
    identityKind,
    active: true,
    detachedRequested: false,
    blocked: false,
    conflictRebases: 0,
    conflictRetryAt: null,
    confirmed: null,
  };
}

function conflictRetryPending(scope: PersistenceScope): boolean {
  return scope.conflictRetryAt !== null && Date.now() < scope.conflictRetryAt;
}

function isLocalSchematicDocument(value: unknown): value is SchematicDocument {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['schemaVersion'] === 'number' &&
    Array.isArray(candidate['components']) &&
    Array.isArray(candidate['connections'])
  );
}

function migratedTerminal(
  component: SchematicDocument['components'][number] | undefined,
  terminal: string,
): string {
  if (!component) return terminal;
  const entry = catalogEntry(component);
  if (entry?.terminals[terminal]) return terminal;
  const aliases: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    source: {
      a: entry?.terminals['BAT+'] ? 'BAT+' : 'positive',
      b: entry?.terminals['BAT-'] ? 'BAT-' : 'negative',
    },
    resistor: { a: 'lead-1', b: 'lead-2' },
    led: { a: 'anode', b: 'cathode' },
    button: { a: 'SW-A1', b: 'SW-B1' },
    switch: {
      a: 'common',
      b: switchSelectedTerminal(component),
    },
    potentiometer: { a: 'terminal-1', b: 'terminal-2', wiper: 'wiper' },
    diode: { a: 'anode', b: 'cathode' },
    lamp: { a: 'L1', b: 'L2' },
  };
  const migrated = aliases[component.kind]?.[terminal] ?? terminal;
  return entry?.terminals[migrated] ? migrated : terminal;
}

export function normalizeLoadedDocument(document: SchematicDocument): SchematicDocument {
  const legacy = document as SchematicDocument & {
    schemaVersion?: number;
    viewport?: SchematicDocument['viewport'];
    simulation?: SchematicDocument['simulation'];
  };
  const components = document.components.map((component) => {
    const componentTypeId = component.componentTypeId ?? defaultProductionType(component.kind);
    const entry = componentTypeId ? catalogEntry(componentTypeId) : null;
    const board = componentTypeId ? productionBreadboard(componentTypeId) : null;
    const productionPinIds = Object.keys(entry?.terminals ?? {});
    // Owner L298N has 11 permanent wire terminals. With a physical ENA/ENB
    // shunt removed, that header contact becomes an additional external PWM
    // terminal. These *two* optional pads must survive save/reload while all
    // other pseudo-jumper contacts remain unavailable as wire terminals.
    const l298nPinIds =
      componentTypeId === 'l298n-motor-driver' && productionPinIds.length === 11
        ? [
            ...productionPinIds,
            ...(component.stateProperties?.['enaJumperInstalled'] === false ? ['ENA'] : []),
            ...(component.stateProperties?.['enbJumperInstalled'] === false ? ['ENB'] : []),
          ]
        : null;
    const pinIds =
      l298nPinIds ??
      (productionPinIds.length > 0 &&
      (!component.pinIds || component.pinIds.some((pinId) => !entry?.terminals[pinId]))
        ? productionPinIds
        : (component.pinIds ?? productionPinIds));
    const internalConnections =
      component.internalConnections ??
      (board
        ? Object.values(board.groups).flatMap((holes) => {
            const first = holes[0];
            return first ? holes.slice(1).map((hole) => [first, hole] as [string, string]) : [];
          })
        : componentTypeId === 'button-tactile-6mm'
          ? ([
              ['SW-A1', 'SW-A2'],
              ['SW-B1', 'SW-B2'],
            ] as [string, string][])
          : componentTypeId === 'seven-segment-display'
            ? ([['top-3', 'bottom-3']] as [string, string][])
            : []);
    return {
      ...component,
      ...(componentTypeId
        ? { componentTypeId, variantId: component.variantId ?? componentTypeId }
        : {}),
      stateProperties: { ...entry?.defaultStateProperties, ...component.stateProperties },
      pinIds,
      ...(internalConnections.length > 0 ? { internalConnections } : {}),
    };
  });
  const componentById = new Map(components.map((component) => [component.id, component]));
  const connections = document.connections.map((connection) => ({
    ...connection,
    from: {
      ...connection.from,
      terminal: migratedTerminal(
        componentById.get(connection.from.componentId),
        connection.from.terminal,
      ),
    },
    to: {
      ...connection.to,
      terminal: migratedTerminal(
        componentById.get(connection.to.componentId),
        connection.to.terminal,
      ),
    },
  }));
  let normalized: SchematicDocument = {
    ...document,
    schemaVersion: document.schemaVersion === 5 ? 5 : 4,
    components,
    connections,
    viewport: legacy.viewport ?? { x: 0, y: 0, zoom: 1 },
    // A document opens with the simulation stopped, whatever it was doing when it
    // was last saved. Running is something the person is doing, not something the
    // circuit is: reloading the page used to resume a simulation nobody started,
    // with the board locked against editing for a reason that had scrolled off
    // the screen an hour earlier.
    simulation: { ...(legacy.simulation ?? { maxIterations: 24 }), running: false },
  };
  for (const component of normalized.components) {
    if (Object.keys(component.holeBindings ?? {}).length > 0) {
      normalized = snapComponentToBreadboard(normalized, component.id);
    }
  }
  return normalized;
}

export function useWorkbenchProjectState(projectId: string, userId: string, seatLearner = false) {
  const [project, setProject] = useState<Project | null>(null);
  const [document, setDocumentState] = useState<SchematicDocument | null>(null);
  const [savedDocument, setSavedDocument] = useState<SchematicDocument | null>(null);
  const [savingDocument, setSavingDocument] = useState<SchematicDocument | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  // Internal save state. The header deliberately renders only a short,
  // user-facing fact and never exposes revision/CAS protocol language.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveIssue, setSaveIssue] = useState<EditorPersistenceIssue | null>(null);
  const [localDocument, setLocalDocument] = useState<SchematicDocument | null>(null);
  const [result, setResult] = useState<SolveResult | null>(null);
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [notice, setNotice] = useState<string | null>(null);
  const [simulationRunning, setSimulationRunning] = useState(false);
  const [simulationStatusRef] = useState(createSimulationReadiness);
  const setSimulationStatus = simulationStatusRef.set;
  const [busy, setBusy] = useState(false);
  const [projectTitle, setProjectTitle] = useState('');
  const [historyTick, setHistoryTick] = useState(0);

  const historyRef = useRef<HistoryState>({ entries: [], cursor: -1 });
  // Read when a save resolves: React state still holds the document as it was
  // when the request started.
  const documentRef = useRef<SchematicDocument | null>(null);
  const savedDocumentRef = useRef<SchematicDocument | null>(null);
  const savingDocumentRef = useRef<SchematicDocument | null>(null);
  // Exact server document at serverRevisionRef. Unlike savedDocument, this is
  // never a locally merged view and can therefore serve as the base of a safe
  // three-way merge after a 409 response.
  const serverDocumentRef = useRef<SchematicDocument | null>(null);
  // Saves run one at a time and in call order, so the stored draft cannot end up
  // holding an older document than the one the editor last sent.
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingSavesRef = useRef(0);
  const autosaveSchedulerRef = useRef<WorkbenchAutosaveScheduler<SchematicDocument> | null>(null);
  // A queued save can still be in flight when the hook is pointed at another
  // project. Its response describes the previous project and must not be
  // written into the new one's state.
  const serverRevisionRef = useRef<number | null>(null);
  const identityKind = seatLearner ? 'seat' : 'account';
  const recovery = useMemo(() => {
    let session: Storage | null = null;
    try {
      session = window.sessionStorage;
    } catch {
      /* recovery still works without a reload hint */
    }
    return createElectronicsProjectRecovery<SchematicDocument>(
      () => window.localStorage,
      session,
      projectId,
      userId,
      identityKind,
      (source, confirmed, preserveOriginal) => {
        const original = normalizeLoadedDocument(source.document);
        const repair = repairElectronicsDocumentIdentifiers(original);
        if (repair.status === 'blocked') return false;
        const repaired = repair.document;
        const local = repaired ?? original;
        const remote = normalizeLoadedDocument(confirmed);
        if (electronicsDocumentsEqual(local, remote)) return !repaired || preserveOriginal();
        if (!source.baseDocument) return false;
        const originalBase = normalizeLoadedDocument(source.baseDocument);
        const baseRepair = repairElectronicsDocumentIdentifiers(originalBase);
        if (baseRepair.status === 'blocked') return false;
        const repairedBase = baseRepair.document;
        const merged = mergeElectronicsDocuments(repairedBase ?? originalBase, local, remote);
        return (
          merged.ok &&
          electronicsDocumentsEqual(merged.document, remote) &&
          (!(repaired || repairedBase) || preserveOriginal())
        );
      },
    );
  }, [projectId, userId, identityKind]);
  const scopeRef = useRef(createPersistenceScope(projectId, userId, identityKind));
  if (
    scopeRef.current.projectId !== projectId ||
    scopeRef.current.userId !== userId ||
    scopeRef.current.identityKind !== identityKind
  ) {
    scopeRef.current.active = false;
    scopeRef.current = createPersistenceScope(projectId, userId, identityKind);
    documentRef.current = null;
    savedDocumentRef.current = null;
    savingDocumentRef.current = null;
    serverDocumentRef.current = null;
    serverRevisionRef.current = null;
    saveQueueRef.current = Promise.resolve();
    pendingSavesRef.current = 0;
  }
  const scope = scopeRef.current;
  const loadedScopeRef = useRef<typeof scope | null>(null);
  const loadGenerationRef = useRef(0);
  const retryAtRef = useRef<number | null>(null);
  const saveIssueRef = useRef<EditorPersistenceIssue | null>(null);
  const inScope = useCallback(() => scope.active && scopeRef.current === scope, [scope]);
  const storeLocal = useCallback(
    (next: SchematicDocument): void => {
      if (!inScope()) return;
      const baseRevision = serverRevisionRef.current;
      const stored =
        baseRevision !== null &&
        recovery.write({
          baseRevision,
          ...(serverDocumentRef.current ? { baseDocument: serverDocumentRef.current } : {}),
          document: next,
        });
      setLocalDocument(stored ? next : null);
    },
    [inScope, recovery],
  );

  const saveStatus = draftSaveStatus({
    document,
    savedDocument,
    savingDocument,
    failed: saveFailed,
  });
  const saveFailedRef = useRef(saveFailed);
  saveFailedRef.current = saveFailed;

  // Every document write goes through here so the ref and the dirty state move
  // together: no call site can change the document and forget to mark it unsaved.
  const setDocument = useCallback(
    (next: SchematicDocument): void => {
      if (!inScope()) return;
      documentRef.current = next;
      storeLocal(next);
      // A new document does not fix a failed transport, expired session or CAS conflict.
      autosaveSchedulerRef.current?.update();
      setDocumentState(next);
    },
    [inScope, storeLocal],
  );

  const getCurrentDocument = useCallback((): SchematicDocument | null => documentRef.current, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (!inScope() || (event.key !== null && !event.key.startsWith('asa-project-local-draft:')))
        return;
      const current = documentRef.current;
      const local = recovery.readOwned();
      try {
        setLocalDocument(
          current && local && JSON.stringify(local.document) === JSON.stringify(current)
            ? current
            : null,
        );
      } catch {
        setLocalDocument(null);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [inScope, recovery]);

  const initialiseHistory = useCallback((next: SchematicDocument) => {
    historyRef.current = { entries: [cloneJson(next)], cursor: 0 };
    setHistoryTick((value) => value + 1);
  }, []);

  const load = useCallback(async () => {
    if (!inScope()) return;
    const generation = ++loadGenerationRef.current;
    saveFailedRef.current = false;
    retryAtRef.current = null;
    saveIssueRef.current = null;
    setLocalDocument(null);
    setBusy(false);
    setStatus('loading');
    const session = seatLearner ? await api.classroomStudentMe() : await api.me();
    if (!inScope() || generation !== loadGenerationRef.current) return;
    const identity =
      session.ok && session.data.authenticated
        ? 'student' in session.data
          ? session.data.student.seatId
          : session.data.user.id
        : null;
    if (identity !== userId) {
      loadedScopeRef.current = scope;
      setStatus('error');
      return;
    }
    const response = await api.openProject<SchematicDocument, SolveResult>(projectId);
    if (!inScope() || generation !== loadGenerationRef.current) return;
    if (!response.ok) {
      loadedScopeRef.current = scope;
      setStatus('error');
      return;
    }
    setProject(response.data.project);
    setProjectTitle(response.data.project.title);
    const serverDocument = normalizeLoadedDocument(response.data.draft.document);
    const local = recovery.read();
    const originalLocal =
      local && isLocalSchematicDocument(local.document)
        ? normalizeLoadedDocument(local.document)
        : null;
    const originalLocalBase =
      local?.baseDocument && isLocalSchematicDocument(local.baseDocument)
        ? normalizeLoadedDocument(local.baseDocument)
        : null;
    const serverRepair = repairElectronicsDocumentIdentifiers(serverDocument);
    const localRepair = originalLocal && repairElectronicsDocumentIdentifiers(originalLocal);
    const baseRepair = originalLocalBase && repairElectronicsDocumentIdentifiers(originalLocalBase);
    if ([serverRepair, localRepair, baseRepair].some((repair) => repair?.status === 'blocked')) {
      // Ambiguous identities or unrelated corruption must not rewrite the source slot.
      loadedScopeRef.current = scope;
      setStatus('error');
      return;
    }
    const repairedServer = serverRepair.document;
    const repairedLocal = localRepair?.document;
    const repairedBase = baseRepair?.document;
    if (
      (local && !recovery.preserveOriginal(local, Boolean(repairedLocal || repairedBase))) ||
      (repairedServer &&
        !recovery.preserveOriginal({
          schemaVersion: 3,
          projectId,
          userId,
          identityKind,
          moduleKey: 'electronics',
          baseRevision: response.data.draft.revision,
          document: response.data.draft.document,
          updatedAt: response.data.draft.updatedAt,
        }))
    ) {
      // Never rewrite a recovery slot until the full original has verified storage.
      loadedScopeRef.current = scope;
      setStatus('error');
      return;
    }
    const localDocument = repairedLocal ?? originalLocal;
    const localBaseDocument = repairedBase ?? originalLocalBase;
    const projectedServer = repairedServer ?? serverDocument;
    const migrated =
      repairedServer !== null ||
      !electronicsDocumentPayloadsEqual(serverDocument, response.data.draft.document);
    const localMatchesServer =
      localDocument !== null && electronicsDocumentsEqual(localDocument, serverDocument);
    const restored = localDocument !== null && !localMatchesServer;
    let revisionConflict = false;
    let mergedLocalDraft = false;
    let nextDocument = restored ? (localDocument as SchematicDocument) : projectedServer;
    serverDocumentRef.current = serverDocument;
    serverRevisionRef.current = response.data.draft.revision;
    scope.confirmed = { revision: response.data.draft.revision, document: serverDocument };
    if (restored && local && local.baseRevision !== response.data.draft.revision) {
      const merged = localBaseDocument
        ? mergeElectronicsDocuments(localBaseDocument, nextDocument, projectedServer)
        : null;
      if (merged?.ok) {
        nextDocument = merged.document;
        mergedLocalDraft = true;
      } else {
        revisionConflict = true;
        // Keep the original base revision so the next edit cannot silently
        // overwrite the newer server document. A later save will retry the
        // same safe merge or return the actionable conflict again.
        serverRevisionRef.current = local.baseRevision;
        serverDocumentRef.current = originalLocalBase;
      }
    }
    documentRef.current = nextDocument;
    loadedScopeRef.current = scope;
    if (restored || migrated) storeLocal(nextDocument);
    setSaveFailed(false);
    setSaveError(null);
    setSaveIssue(null);
    setDocumentState(nextDocument);
    setResult(response.data.result);
    setVersions(response.data.versions);
    // A migrated document is not what the server holds, so it stays unsaved
    // until autosave writes the migration back.
    const knownSavedDocument =
      !migrated && mergedLocalDraft && electronicsDocumentsEqual(nextDocument, serverDocument)
        ? nextDocument
        : restored
          ? serverDocument
          : migrated
            ? null
            : nextDocument;
    savedDocumentRef.current = knownSavedDocument;
    setSavedDocument(knownSavedDocument);
    savingDocumentRef.current = null;
    setSavingDocument(null);
    setSimulationRunning(nextDocument.simulation.running);
    setSimulationStatus(nextDocument.simulation.running ? 'running' : 'stopped');
    initialiseHistory(nextDocument);
    if (knownSavedDocument === nextDocument) {
      recovery.clear(nextDocument);
      setLocalDocument(null);
    }
    if (revisionConflict) {
      scope.blocked = true;
      setSaveFailed(true);
      saveFailedRef.current = true;
      saveIssueRef.current = 'conflict';
      setSaveError('Не удалось сохранить последние изменения на сервере.');
      setSaveIssue('conflict');
      setNotice(null);
    } else if (mergedLocalDraft) {
      setNotice('Независимые изменения схемы автоматически совмещены.');
    } else if (restored) {
      setNotice('Восстановлены несохранённые изменения из этого браузера.');
    }
    setStatus('ready');
  }, [initialiseHistory, projectId, userId, seatLearner, inScope, scope, storeLocal, recovery]);

  useEffect(() => {
    scope.active = true;
    void load();
  }, [load, scope]);

  useEffect(() => {
    if (status !== 'ready' || simulationRunning) return;
    let active = true;
    let requestInFlight = false;
    const synchronize = async (): Promise<void> => {
      if (
        requestInFlight ||
        saveFailedRef.current ||
        savingDocumentRef.current !== null ||
        documentRef.current === null ||
        documentRef.current !== savedDocumentRef.current
      ) {
        return;
      }
      requestInFlight = true;
      try {
        const response = await api.openProject<SchematicDocument, SolveResult>(projectId);
        if (
          !active ||
          !inScope() ||
          !response.ok ||
          response.data.draft.revision <= (serverRevisionRef.current ?? -1) ||
          documentRef.current !== savedDocumentRef.current
        ) {
          return;
        }
        const remoteDocument = normalizeLoadedDocument(response.data.draft.document);
        serverRevisionRef.current = response.data.draft.revision;
        serverDocumentRef.current = remoteDocument;
        scope.confirmed = { revision: response.data.draft.revision, document: remoteDocument };
        documentRef.current = remoteDocument;
        savedDocumentRef.current = remoteDocument;
        setProject(response.data.project);
        setProjectTitle(response.data.project.title);
        setDocumentState(remoteDocument);
        setSavedDocument(remoteDocument);
        setResult(response.data.result);
        setVersions(response.data.versions);
        recovery.clear(remoteDocument);
        setLocalDocument(null);
        initialiseHistory(remoteDocument);
        setNotice('Получены изменения общей схемы.');
      } finally {
        requestInFlight = false;
      }
    };
    const onFocus = (): void => void synchronize();
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [initialiseHistory, projectId, userId, recovery, inScope, scope, simulationRunning, status]);

  const pushHistory = useCallback((next: SchematicDocument): void => {
    const state = historyRef.current;
    const current = state.entries[state.cursor];
    if (current && JSON.stringify(current) === JSON.stringify(next)) return;
    const entries = [...state.entries.slice(0, state.cursor + 1), cloneJson(next)].slice(-80);
    historyRef.current = { entries, cursor: entries.length - 1 };
    setHistoryTick((value) => value + 1);
  }, []);

  const commitDocument = useCallback(
    (next: SchematicDocument, message?: string): void => {
      setDocument(next);
      pushHistory(next);
      if (message) setNotice(message);
    },
    [pushHistory, setDocument],
  );

  const canUndo = historyRef.current.cursor > 0;
  const canRedo =
    historyRef.current.cursor >= 0 &&
    historyRef.current.cursor < historyRef.current.entries.length - 1;
  void historyTick;

  function undo(
    allow?: (current: SchematicDocument, target: SchematicDocument) => boolean,
  ): boolean {
    const history = historyRef.current;
    const current = documentRef.current;
    const target = history.entries[history.cursor - 1];
    if (history.cursor <= 0 || !current || !target || (allow && !allow(current, target)))
      return false;
    history.cursor -= 1;
    setDocument(retainAnnotationVersion(current, cloneJson(target)));
    setHistoryTick((value) => value + 1);
    setNotice('Последнее изменение отменено.');
    return true;
  }

  function redo(
    allow?: (current: SchematicDocument, target: SchematicDocument) => boolean,
  ): boolean {
    const history = historyRef.current;
    const current = documentRef.current;
    const target = history.entries[history.cursor + 1];
    if (
      history.cursor >= history.entries.length - 1 ||
      !current ||
      !target ||
      (allow && !allow(current, target))
    )
      return false;
    history.cursor += 1;
    setDocument(retainAnnotationVersion(current, cloneJson(target)));
    setHistoryTick((value) => value + 1);
    setNotice('Изменение повторено.');
    return true;
  }

  const failSave = useCallback(
    (issue: EditorPersistenceIssue, transient: boolean, rejection?: number): void => {
      scope.blocked = !transient;
      scope.rejection = rejection;
      if (!inScope()) return;
      if (documentRef.current) storeLocal(documentRef.current);
      saveFailedRef.current = true;
      saveIssueRef.current = issue;
      retryAtRef.current = transient ? Date.now() + transientSaveRetryDelay() : null;
      setSaveFailed(true);
      setSaveError('Не удалось сохранить последние изменения на сервере.');
      setSaveIssue(issue);
      setNotice(null);
      autosaveSchedulerRef.current?.update();
    },
    [inScope, scope, storeLocal],
  );

  const sendDraft = useCallback(
    async (
      nextDocument: SchematicDocument,
      quiet: boolean,
      unloading = false,
      detached = false,
    ): Promise<SolveResult | null> => {
      const sentForProject = projectId;
      const canSend = () => inScope() || (detached && scopeRef.current === scope);
      if (!canSend()) return null;
      // Genuine unmount uses only its own confirmed revision and captured document.
      const baseRevision = detached
        ? (scope.confirmed?.revision ?? null)
        : serverRevisionRef.current;
      if (baseRevision === null) {
        failSave('server', false);
        return null;
      }
      if (inScope()) {
        savingDocumentRef.current = nextDocument;
        setSavingDocument(nextDocument);
      }
      try {
        // Server-issued session identity, not an assumed cookie after another tab logs in.
        // Keepalive is best effort; it must not bypass the same identity check.
        {
          const session = seatLearner ? await api.classroomStudentMe() : await api.me();
          if (!canSend()) return null;
          if (!session.ok) {
            failSave(
              session.status === 401 || session.status === 403 ? 'auth' : 'offline',
              session.status === 0 || session.status === 408 || session.status >= 500,
            );
            return null;
          }
          const identity = session.data.authenticated
            ? 'student' in session.data
              ? session.data.student.seatId
              : session.data.user.id
            : null;
          if (identity !== userId) {
            failSave('auth', false);
            return null;
          }
        }
        if (!canSend()) return null;
        const response = unloading
          ? await api.saveDraft<SchematicDocument, SolveResult>(
              sentForProject,
              nextDocument,
              baseRevision,
              { unloading: true },
            )
          : await api.saveDraft<SchematicDocument, SolveResult>(
              sentForProject,
              nextDocument,
              baseRevision,
            );
        // A successful HTTP response alone cannot retire a recovery draft.
        if (response.ok) {
          const draft = response.data?.draft;
          if (
            draft?.projectId !== sentForProject ||
            !Number.isSafeInteger(draft.revision) ||
            draft.revision !== baseRevision + 1 ||
            !confirmsDocument(nextDocument, draft.document)
          ) {
            failSave('server', false);
            return null;
          }
          scope.confirmed = { revision: response.data.draft.revision, document: nextDocument };
          scope.blocked = false;
          scope.conflictRebases = 0;
          scope.conflictRetryAt = null;
        } else {
          scope.blocked = !(
            response.status === 0 ||
            response.status === 408 ||
            response.status >= 500
          );
        }
        if (!inScope()) return null;
        if (!response.ok) {
          if (response.error.code === 'project_revision_conflict') {
            const latest = await api.openProject<SchematicDocument, SolveResult>(sentForProject);
            const baseDocument = serverDocumentRef.current;
            if (
              latest.ok &&
              latest.data.project.id === sentForProject &&
              latest.data.draft.projectId === sentForProject &&
              Number.isSafeInteger(latest.data.draft.revision) &&
              latest.data.draft.revision > baseRevision &&
              baseDocument &&
              inScope()
            ) {
              const remoteDocument = normalizeLoadedDocument(latest.data.draft.document);
              const sentMerge = mergeElectronicsDocuments(
                baseDocument,
                nextDocument,
                remoteDocument,
              );
              const currentDocument = documentRef.current ?? nextDocument;
              const liveMerge = sentMerge.ok
                ? mergeElectronicsDocuments(nextDocument, currentDocument, sentMerge.document)
                : sentMerge;
              if (liveMerge.ok) {
                const mergedDocument = liveMerge.document;
                const reconciled = electronicsDocumentsEqual(mergedDocument, remoteDocument);
                if (!reconciled && scope.conflictRebases >= MAX_CONFLICT_REBASES) {
                  failSave('conflict', false);
                  return null;
                }
                scope.conflictRebases = reconciled ? 0 : scope.conflictRebases + 1;
                scope.conflictRetryAt = reconciled ? null : Date.now() + AUTOSAVE_INTERVAL_MS;
                serverRevisionRef.current = latest.data.draft.revision;
                serverDocumentRef.current = remoteDocument;
                scope.confirmed = {
                  revision: latest.data.draft.revision,
                  document: reconciled ? mergedDocument : remoteDocument,
                };
                scope.blocked = false;
                // A readback can confirm a write whose reply was lost. Preserve
                // local viewport state, but share identity for the saved indicator.
                const knownSaved = reconciled ? mergedDocument : remoteDocument;
                savedDocumentRef.current = knownSaved;
                setSavedDocument(knownSaved);
                documentRef.current = mergedDocument;
                setDocumentState(mergedDocument);
                setResult(reconciled ? latest.data.result : null);
                setVersions(latest.data.versions);
                saveFailedRef.current = false;
                saveIssueRef.current = null;
                retryAtRef.current = scope.conflictRetryAt;
                setSaveFailed(false);
                setSaveError(null);
                setSaveIssue(null);
                initialiseHistory(mergedDocument);
                if (reconciled) {
                  recovery.clear(mergedDocument);
                  setLocalDocument(null);
                } else {
                  storeLocal(mergedDocument);
                }
                setNotice(
                  reconciled
                    ? 'Сервер подтвердил текущую версию проекта.'
                    : 'Изменения объединены. Ждём сохранения на сервере.',
                );
                return null;
              }
            }
            failSave('conflict', false);
            reportClientDiagnostic('autosave_failed', 'electronics', {
              phase: 'save',
              httpStatus: 409,
            });
            return null;
          }
          failSave(
            response.status === 0
              ? 'offline'
              : response.status === 401 || response.status === 403
                ? 'auth'
                : 'server',
            response.status === 0 || response.status === 408 || response.status >= 500,
            response.status,
          );
          reportClientDiagnostic('autosave_failed', 'electronics', {
            phase: 'save',
            httpStatus: response.status,
          });
          setNotice(null);
          return null;
        }
        saveFailedRef.current = false;
        saveIssueRef.current = null;
        retryAtRef.current = null;
        setSaveFailed(false);
        setSaveError(null);
        setSaveIssue(null);
        serverRevisionRef.current = response.data.draft.revision;
        serverDocumentRef.current = nextDocument;
        setResult(response.data.result);
        // The server now holds exactly this document, and nothing more. If the
        // user edited while the request was in flight, that edit is still unsaved
        // and both the indicator and autosave have to keep treating it as such.
        savedDocumentRef.current = nextDocument;
        setSavedDocument(nextDocument);
        if (documentRef.current === nextDocument) {
          recovery.clear(nextDocument);
          setLocalDocument(null);
        } else if (documentRef.current) {
          storeLocal(documentRef.current);
        }
        if (!quiet && documentRef.current === nextDocument) setNotice('Все изменения сохранены.');
        return response.data.result;
      } catch {
        reportClientDiagnostic('autosave_failed', 'electronics', { phase: 'save' });
        failSave('offline', true);
        return null;
      } finally {
        // Runs even if saveDraft throws instead of returning { ok: false }.
        // Leaving savingDocument set would pin the indicator on 'saving' and stop
        // autosave from ever firing again. Cleared only if this save is still the
        // one in flight, so a newer request is not disturbed.
        if (inScope() && savingDocumentRef.current === nextDocument) {
          savingDocumentRef.current = null;
          setSavingDocument(null);
          autosaveSchedulerRef.current?.update();
        }
      }
    },
    [
      initialiseHistory,
      projectId,
      userId,
      recovery,
      seatLearner,
      inScope,
      failSave,
      storeLocal,
      scope,
    ],
  );

  const persist = useCallback(
    (
      nextDocument: SchematicDocument,
      quiet = false,
      unloading = false,
      detached = false,
      explicit = !quiet,
    ): Promise<SolveResult | null> => {
      // Do not cancel the scheduled retry when a safety event is suppressed.
      if (!explicit && conflictRetryPending(scope)) return Promise.resolve(null);
      if (explicit && saveFailedRef.current && saveIssueRef.current === 'conflict') {
        // Only an explicit retry starts a new reconciliation budget.
        scope.conflictRebases = 0;
        scope.conflictRetryAt = null;
      }
      autosaveSchedulerRef.current?.markSaveRequested(nextDocument);
      const send = (): Promise<SolveResult | null> => {
        if (detached) {
          if (
            scopeRef.current !== scope ||
            scope.blocked ||
            conflictRetryPending(scope) ||
            scope.confirmed?.document === nextDocument
          )
            return Promise.resolve(null);
          return sendDraft(nextDocument, quiet, unloading, true);
        }
        if (!inScope()) return Promise.resolve(null);
        // A preceding 409 may have replaced the live document with a merge.
        // Sending this older snapshot with the newly loaded revision would erase
        // the remote edit. The same check also drops superseded queued edits.
        if (documentRef.current !== nextDocument) return Promise.resolve(null);
        // Paired visibilitychange/pagehide events can queue the same safety
        // write before savingDocumentRef moves. A failed or completed first
        // request must not cause another automatic write of that snapshot.
        if (
          (quiet && savedDocumentRef.current === nextDocument) ||
          (!explicit &&
            (conflictRetryPending(scope) ||
              (saveFailedRef.current &&
                (retryAtRef.current === null || Date.now() < retryAtRef.current))))
        ) {
          return Promise.resolve(null);
        }
        return sendDraft(nextDocument, quiet, unloading);
      };
      // Start identity verification during the safety event. After a real browser
      // shutdown either that check or the keepalive PUT may not finish; per-edit
      // confirmed local storage is the recovery path, never a server-save claim.
      const idle = pendingSavesRef.current === 0;
      pendingSavesRef.current += 1;
      const queued = unloading && idle ? send() : saveQueueRef.current.then(send);
      saveQueueRef.current = queued.then(
        () => {
          if (inScope()) pendingSavesRef.current -= 1;
        },
        () => {
          if (inScope()) pendingSavesRef.current -= 1;
        },
      );
      return queued;
    },
    [sendDraft, inScope, scope],
  );

  useEffect(() => {
    if (status !== 'ready') return;
    const scheduler = new WorkbenchAutosaveScheduler<SchematicDocument>(
      () => ({
        document: documentRef.current,
        savedDocument: savedDocumentRef.current,
        savingDocument: savingDocumentRef.current,
        failed: saveFailedRef.current,
        retryAt: retryAtRef.current,
        paused: simulationStatusRef.current === 'starting',
      }),
      (current) => void persist(current, true),
    );
    autosaveSchedulerRef.current = scheduler;
    scheduler.update();
    return () => {
      scheduler.dispose();
      if (autosaveSchedulerRef.current === scheduler) autosaveSchedulerRef.current = null;
    };
  }, [persist, status]);

  useEffect(() => {
    autosaveSchedulerRef.current?.update();
  }, [document, savedDocument, savingDocument, saveFailed, simulationRunning]);

  useEffect(() => {
    const flush = (detached = false): void => {
      // A project switch must not send the new project's document through the
      // old route's save closure during effect cleanup.
      if (!inScope()) return;
      if (simulationStatusRef.current === 'starting') return;
      const current = documentRef.current;
      // Read the refs here: pagehide can follow an edit before React commits a
      // new render, so the previous render's indicator may still say "saved".
      if (
        !saveFailedRef.current &&
        current &&
        current !== savedDocumentRef.current &&
        (detached || current !== savingDocumentRef.current)
      ) {
        if (detached && scope.detachedRequested) return;
        if (detached) scope.detachedRequested = true;
        void persist(current, true, true, detached);
      }
    };
    const onVisibility = (): void => {
      if (globalThis.document.visibilityState === 'hidden') flush();
    };
    globalThis.document.addEventListener('visibilitychange', onVisibility);
    const onPageHide = (): void => flush();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      // SPA navigation does not fire pagehide. Leaving the editor still gets
      // the same immediate safety write while the browser remains alive.
      flush(true);
      scope.active = false;
      globalThis.document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [persist, inScope, scope]);

  const confirmSimulationStarted = useCallback((): void => {
    if (simulationStatusRef.current !== 'starting') return;
    setSimulationStatus((current) => (current === 'starting' ? 'running' : current));
    autosaveSchedulerRef.current?.update();
  }, [setSimulationStatus, simulationStatusRef]);

  async function saveNow(): Promise<void> {
    const current = documentRef.current;
    if (!current || busy) return;
    setBusy(true);
    await persist(current);
    if (inScope()) setBusy(false);
  }

  const needsSave = () =>
    inScope() &&
    documentRef.current !== null &&
    (saveFailedRef.current || documentRef.current !== savedDocumentRef.current);

  // An intentional navigation can wait for an ACK. Unlike pagehide it must not
  // treat a queued write, a local backup or a successful rebase as a server save.
  const saveBeforeLeave = async (): Promise<void> => {
    if (pendingSavesRef.current) await saveQueueRef.current;
    const current = documentRef.current;
    const starting = () => simulationStatusRef.current === 'starting';
    if (!current || !needsSave() || starting()) return;
    await persist(current, true, false, false, true);
    // A safe three-way merge changes the live document. Use the updated base,
    // never the pre-merge snapshot. Bound this explicit flush to one follow-up.
    const merged = documentRef.current;
    if (
      merged &&
      needsSave() &&
      !saveFailedRef.current &&
      scope.conflictRetryAt !== null &&
      !starting()
    ) {
      await persist(merged, true, false, false, true);
    }
  };

  const copyTitle =
    scope.copy?.document === document
      ? scope.copy.title
      : (project?.title ?? 'Электроника').slice(0, 225) + ' — восстановленная копия';
  const canCopy = !!project && !project.privateClassroomCopy && !project.isLearningWork;
  async function saveConflictCopy(stillRequested: () => boolean = () => true): Promise<boolean> {
    const current = documentRef.current;
    if (
      !current ||
      !canCopy ||
      !inScope() ||
      saveIssueRef.current !== 'conflict' ||
      pendingSavesRef.current ||
      simulationStatusRef.current === 'starting'
    )
      return false;
    const valid = () =>
      stillRequested() &&
      inScope() &&
      documentRef.current === current &&
      saveIssueRef.current === 'conflict' &&
      pendingSavesRef.current === 0;
    const sameActor = async () => {
      const session = seatLearner ? await api.classroomStudentMe() : await api.me();
      return (
        valid() &&
        session.ok &&
        session.data.authenticated &&
        ('student' in session.data ? session.data.student.seatId : session.data.user.id) === userId
      );
    };
    if (!(await sameActor())) return false;
    // The existing duplicate endpoint enforces classroom and Learning policy.
    // Reuse the idempotency key even if either reply is lost. Never update an
    // already edited copy or the original project to force a resolution.
    if (scope.copy?.document !== current)
      scope.copy = { key: newClientId(), document: current, title: copyTitle };
    const created = await api.duplicateProject(projectId, scope.copy.title, scope.copy.key);
    if (!created.ok || !valid()) return false;
    const target = created.data.project;
    if (
      !target.id ||
      target.id === projectId ||
      target.moduleKey !== 'electronics' ||
      !(await sameActor())
    )
      return false;
    // The duplicate inherits the other computer's schema. Preserve the format
    // without importing its annotations into the pupil's independent copy.
    const snapshot = await api.openProject<SchematicDocument, SolveResult>(target.id);
    if (
      !snapshot.ok ||
      !valid() ||
      snapshot.data.project.id !== target.id ||
      snapshot.data.draft.projectId !== target.id
    )
      return false;
    const copyDocument = retainAnnotationVersion(snapshot.data.draft.document, current);
    let readback = snapshot;
    if (snapshot.data.draft.revision === 1) {
      if (!(await sameActor())) return false;
      const written = await api.saveDraft<SchematicDocument, SolveResult>(
        target.id,
        copyDocument,
        1,
      );
      if (!valid() || (!written.ok && written.status !== 409 && written.status !== 0)) return false;
      const checked = await api.openProject<SchematicDocument, SolveResult>(target.id);
      if (!checked.ok) return false;
      readback = checked;
    }
    if (
      !valid() ||
      readback.data.project.id !== target.id ||
      readback.data.draft.projectId !== target.id ||
      !Number.isSafeInteger(readback.data.draft.revision) ||
      readback.data.draft.revision < 2 ||
      !confirmsDocument(copyDocument, readback.data.draft.document)
    )
      return false;
    recovery.clear(current);
    setLocalDocument(null);
    return true;
  }

  async function toggleSimulation(): Promise<void> {
    if (!document || busy) return;
    if (simulationRunning) {
      setSimulationStatus('stopping');
      setSimulationRunning(false);
      setSimulationStatus('stopped');
      setResult(null);
      setNotice(null);
      return;
    }
    setSimulationStatus('starting');
    setResult(null);
    setSimulationRunning(true);
    // Circuits starts immediately and keeps the stage quiet. Electrical
    // problems belong to the affected part, not to a global toast.
    setNotice(null);
    // Starting a simulation is runtime activity, not a project edit. The same
    // pure solver runs locally, but no draft revision, undo entry or autosave is
    // created merely because the learner pressed Start.
  }

  function resetSimulation(): void {
    if (!document) return;
    setSimulationRunning(false);
    setSimulationStatus('stopped');
    setResult(null);
    setNotice(null);
  }

  async function checkpoint(): Promise<void> {
    if (!document || busy || !inScope()) return;
    setBusy(true);
    const saved = await persist(document, true, false, false, true);
    if (!inScope()) return;
    const response = saved ? await api.createCheckpoint(projectId) : null;
    if (!inScope()) return;
    setBusy(false);
    if (response?.ok) {
      setVersions((current) => [response.data.version, ...current]);
      setNotice(`Создана неизменяемая версия №${response.data.version.versionNo}.`);
    } else {
      setNotice('Не удалось создать версию.');
    }
  }

  async function renameProject(): Promise<void> {
    const trimmed = projectTitle.trim();
    if (!project || !trimmed || trimmed === project.title) {
      setProjectTitle(project?.title ?? projectTitle);
      return;
    }
    const response = await api.renameProject(project.id, trimmed);
    if (response.ok) {
      setProject(response.data.project);
      setProjectTitle(response.data.project.title);
      setNotice('Название проекта изменено.');
    } else {
      setProjectTitle(project.title);
      setNotice('Не удалось изменить название проекта.');
    }
  }

  useReportProjectSaveEvidence(
    serverRevisionRef.current,
    saveStatus === 'saved' && status === 'ready',
  );
  return {
    project,
    document: loadedScopeRef.current === scope ? document : null,
    serverRevision: serverRevisionRef.current,
    setDocument,
    getCurrentDocument,
    result,
    versions,
    status: loadedScopeRef.current === scope ? status : 'loading',
    saveStatus,
    saveError,
    saveIssue:
      saveStatus === 'dirty' && scope.conflictRebases > 0 ? ('merge-pending' as const) : saveIssue,
    localCopySaved:
      document !== null && localDocument === document && loadedScopeRef.current === scope,
    exportEmergencyCopy: () => {
      const current = getCurrentDocument();
      if (!current || !inScope()) return;
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(current, null, 2)], { type: 'application/json' }),
      );
      const link = globalThis.document.createElement('a');
      link.href = url;
      link.download = 'asa-electronics-emergency.json';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    },
    notice,
    setNotice,
    simulationRunning,
    simulationReadiness: simulationStatusRef,
    get simulationStatus() {
      return simulationStatusRef.read();
    },
    confirmSimulationStarted,
    busy,
    projectTitle,
    setProjectTitle,
    canUndo,
    canRedo,
    undo,
    redo,
    pushHistory,
    commitDocument,
    saveNow,
    saveBeforeLeave,
    departure: {
      needsSave,
      inScope,
      canCopy,
      copyTitle,
      saveConflictCopy,
      rejection: saveFailed ? scope.rejection : undefined,
    },
    toggleSimulation,
    resetSimulation,
    checkpoint,
    renameProject,
  };
}
import { reportClientDiagnostic } from '../client-diagnostics';
import { retainAnnotationVersion } from './workbench-annotations';
