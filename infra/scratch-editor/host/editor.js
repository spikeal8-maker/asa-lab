(() => {
  const THUMBNAIL_WIDTH = 480;
  const THUMBNAIL_HEIGHT = 360;
  const SNAPSHOT_MAX_BYTES = 262_144;
  const WEBP_QUALITIES = [0.92, 0.84, 0.76, 0.68, 0.6, 0.52];

  const failure = (code) => Object.assign(new Error(code), { code });
  const chooseAutoSaveIntervalSecs = () => {
    if (!globalThis.crypto?.getRandomValues) return 60;
    const value = new Uint8Array(1);
    globalThis.crypto.getRandomValues(value);
    // ProjectSaverHOC arms once on the first dirty transition. Later edits do
    // not move its deadline, so the checkpoint remains bounded during activity.
    return 55 + (value[0] % 11);
  };

  const readBlobAsDataUrl = (blob) =>
    new Promise((resolve) => {
      const reader = new FileReader();
      reader.onerror = () => resolve(null);
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.readAsDataURL(blob);
    });

  const canvasToBlob = (canvas, type, quality) =>
    new Promise((resolve) => {
      canvas.toBlob(resolve, type, quality);
    });

  const prepareThumbnailDataUrl = async (blob) => {
    if (!(blob instanceof Blob) || !['image/png', 'image/webp'].includes(blob.type)) return null;
    if (blob.size <= SNAPSHOT_MAX_BYTES) return readBlobAsDataUrl(blob);
    if (typeof globalThis.createImageBitmap !== 'function') return null;

    let bitmap;
    try {
      bitmap = await globalThis.createImageBitmap(blob);
      if (bitmap.width !== THUMBNAIL_WIDTH || bitmap.height !== THUMBNAIL_HEIGHT) return null;
      const canvas = document.createElement('canvas');
      canvas.width = THUMBNAIL_WIDTH;
      canvas.height = THUMBNAIL_HEIGHT;
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.drawImage(bitmap, 0, 0, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT);
      for (const quality of WEBP_QUALITIES) {
        const encoded = await canvasToBlob(canvas, 'image/webp', quality);
        if (
          encoded &&
          encoded.type === 'image/webp' &&
          encoded.size > 0 &&
          encoded.size <= SNAPSHOT_MAX_BYTES
        ) {
          return readBlobAsDataUrl(encoded);
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      bitmap?.close?.();
    }
  };

  function mountEditor({
    standalone,
    container,
    shell,
    session,
    bootstrap,
    recoveryApi,
    getRuntimeToken,
    refreshRuntimeToken,
    onReady,
    onDirty,
    onActivity,
    onSaveFailure,
    onThumbnailReady,
    onHomeRequest,
  }) {
    let disposePlayerFit = () => {};
    let state = null;
    let vm = null;
    let root = null;
    let disposed = false;
    let loaded = false;
    let projectGeneration = 0;
    let storage = null;
    let recoveryStore = null;
    let recoveryController = null;
    let recoveredRecord = null;
    let recoveryConflict = false;
    let initialProjectLoadedHandled = false;
    let readyReported = false;
    let upstreamProjectSaver = null;
    let saveBeforeExitPromise = null;
    let saveBeforeExitController = null;
    let disposePromise = null;
    let upstreamSaverRearmSequence = 0;
    const upstreamSaverRearmWaiters = new Set();
    const autoSaveIntervalSecs = chooseAutoSaveIntervalSecs();
    let lastActivityReport = -Infinity;
    const recoveryFailureCodes = {
      unavailable: 'scratch-save-recovery',
      restore_failed: 'scratch-save-recovery',
      checkpoint_failed: 'scratch-save-recovery',
      capture_failed: 'scratch-save-recovery',
      base_revision_invalid: 'scratch-save-recovery',
      quota_exceeded: 'scratch-save-recovery-quota',
      media_recovery_required: 'scratch-save-recovery-media',
    };
    const setRecoveryState = (state) => {
      if (disposed || shell.dataset.recoveryState === state) return;
      shell.dataset.recoveryState = state;
      if (!Object.hasOwn(recoveryFailureCodes, state)) return;
      try {
        onSaveFailure?.({ failureCode: recoveryFailureCodes[state], durationMs: 0 });
      } catch {
        // Diagnostics must not interfere with recovery.
      }
    };
    // iframe DOM events do not bubble to ASA. Capture only real input, never
    // pointer movement, VM ticks, dirty notifications, or the health heartbeat.
    const inputTypes = ['pointerdown', 'pointerup', 'keydown', 'input'];
    const noteInput = (event) => {
      if (
        !event.isTrusted ||
        disposed ||
        !loaded ||
        session.mode !== 'editor' ||
        globalThis.document?.visibilityState !== 'visible'
      )
        return;
      const now = Date.now();
      if (now - lastActivityReport < 1000) return;
      lastActivityReport = now;
      try {
        onActivity?.();
      } catch {
        // Telemetry must not enter the fatal runtime path or interrupt a save.
      }
    };
    for (const type of inputTypes) globalThis.window?.addEventListener(type, noteInput, true);
    const createStorage = () =>
      globalThis.AsaBlocksStorage.createReadOnlyStorage(standalone, {
        projectId: session.projectId,
        ...(session.assetScope === 'publication'
          ? { publicationRevisionId: session.versionId }
          : {}),
        projectJson: bootstrap.projectJson,
        assets: bootstrap.assets,
        draftRevision: bootstrap.draftRevision,
        apiOrigin: bootstrap.apiOrigin,
        getRuntimeToken,
        refreshRuntimeToken,
        canSave: session.mode === 'editor',
        getProjectGeneration: () => projectGeneration,
        getProjectAssets: () => vm?.assets ?? [],
        onProjectDurable: ({ savedGeneration }) => {
          void recoveryController?.durable(savedGeneration);
        },
        onSaveFailure: (detail) => {
          if (!disposed) onSaveFailure?.(detail);
        },
        onSaveCompletedStale: () => {
          globalThis.setTimeout(() => {
            if (!disposed && loaded && vm) vm.emit('PROJECT_CHANGED');
            upstreamSaverRearmSequence += 1;
            for (const waiter of [...upstreamSaverRearmWaiters]) {
              if (upstreamSaverRearmSequence > waiter.afterSequence) {
                upstreamSaverRearmWaiters.delete(waiter);
                waiter.resolve(!disposed);
              }
            }
          }, 0);
        },
      });

    const changed = () => {
      if (disposed || !loaded || session.mode !== 'editor') return;
      projectGeneration += 1;
      shell.dataset.projectChanges = String(projectGeneration);
      recoveryController?.schedule(projectGeneration);
      onDirty?.(projectGeneration);
    };
    const running = () => {
      if (!disposed) shell.dataset.projectRunning = 'true';
    };
    const stopped = () => {
      shell.dataset.projectRunning = 'false';
    };

    shell.dataset.editorState = 'loading';
    shell.dataset.projectChanges = '0';
    shell.dataset.projectRunning = 'false';
    shell.dataset.projectSource = bootstrap.hasProjectJson ? 'runtime-session' : 'new-default';
    shell.dataset.recoveryState = 'none';
    shell.dataset.draftRevision = String(bootstrap.draftRevision);

    const disposeVm = () => {
      if (!vm) return;
      vm.removeListener('PROJECT_CHANGED', changed);
      vm.removeListener('PROJECT_RUN_START', running);
      vm.removeListener('PROJECT_RUN_STOP', stopped);
      vm.stopAll();
      vm.quit();
    };

    const dispose = () => {
      if (disposePromise) return disposePromise;
      disposed = true;
      saveBeforeExitController?.abort();
      disposePlayerFit();
      for (const type of inputTypes) globalThis.window?.removeEventListener(type, noteInput, true);
      loaded = false;
      upstreamProjectSaver = null;
      for (const waiter of [...upstreamSaverRearmWaiters]) {
        upstreamSaverRearmWaiters.delete(waiter);
        waiter.resolve(false);
      }
      disposePromise = Promise.resolve(recoveryController?.dispose())
        .catch(() => undefined)
        .then(() => {
          recoveryStore?.close();
          storage?.dispose();
          try {
            disposeVm();
          } finally {
            root?.unmount();
            shell.dataset.editorState = 'disposed';
            shell.dataset.projectRunning = 'false';
          }
        });
      return disposePromise;
    };

    const flushRecovery = () => recoveryController?.flush() ?? Promise.resolve();

    const reportReady = () => {
      if (disposed || readyReported) return;
      loaded = true;
      readyReported = true;
      shell.dataset.editorState = 'ready';
      // Green flag for a loaded read-only publication or review. The editor,
      // device extensions and network integrations keep their explicit start.
      const extensions = bootstrap.projectJson?.extensions;
      if (
        session.mode === 'player' &&
        session.assetScope === 'publication' &&
        Array.isArray(extensions) &&
        extensions.every((id) => id === 'pen' || id === 'music') &&
        vm &&
        typeof vm.start === 'function' &&
        typeof vm.greenFlag === 'function'
      ) {
        try {
          vm.start();
          vm.greenFlag();
        } catch {
          // A blocked automatic start leaves the native green flag available.
          stopped();
        }
      }
      onReady();
    };

    const restoreRecoveredProject = async () => {
      const record = recoveredRecord;
      if (!record || session.mode !== 'editor' || !vm) {
        reportReady();
        return;
      }

      let canonicalProjectJson;
      try {
        canonicalProjectJson = JSON.parse(vm.toJSON());
      } catch {
        setRecoveryState('restore_failed');
        reportReady();
        return;
      }

      shell.dataset.editorState = 'recovering';
      shell.dataset.recoveryState = 'restoring';
      loaded = false;
      try {
        await storage.installRecoveryAssets(record.assets ?? []);
        await vm.loadProject(record.projectJson);
        if (disposed) return;
        projectGeneration = Math.max(0, record.generation - 1);
        loaded = true;
        shell.dataset.projectSource = 'recovery';
        shell.dataset.recoveryState = 'restored';
        // The upstream VM manager clears projectChanged with a zero-delay timer
        // after the canonical server project first loads. Re-arm recovery dirty
        // state on the following task so ProjectSaverHOC observes false -> true.
        await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
        if (disposed) return;
        vm.emit('PROJECT_CHANGED');
        reportReady();
      } catch {
        try {
          await vm.loadProject(canonicalProjectJson);
        } catch {
          // The canonical project had already loaded successfully; recovery remains best-effort.
        }
        if (disposed) return;
        loaded = true;
        setRecoveryState('restore_failed');
        reportReady();
      }
    };

    const start = async () => {
      try {
        if (
          session.mode === 'editor' &&
          recoveryApi &&
          typeof bootstrap.recoveryPrincipalKey === 'string'
        ) {
          try {
            recoveryStore = recoveryApi.createRecoveryStore();
            if (recoveryStore) {
              const selection = await recoveryApi.selectRecovery({
                store: recoveryStore,
                principalKey: bootstrap.recoveryPrincipalKey,
                projectId: session.projectId,
                serverRevision: bootstrap.draftRevision,
                serverProjectJson: bootstrap.projectJson,
              });
              if (selection.kind === 'restore' && selection.record) {
                recoveredRecord = selection.record;
                shell.dataset.recoveryState = 'restore-pending';
              } else if (selection.kind === 'conflict') {
                recoveryConflict = true;
                shell.dataset.recoveryState = 'recovery_conflict';
              } else {
                shell.dataset.recoveryState = selection.kind;
              }
            } else {
              setRecoveryState('unavailable');
            }
          } catch {
            recoveryStore = null;
            setRecoveryState('unavailable');
          }
        }

        storage = createStorage();
        if (
          recoveredRecord &&
          !storage.canRecoverProject(recoveredRecord.projectJson, recoveredRecord.assets ?? [])
        ) {
          recoveredRecord = null;
          setRecoveryState('media_recovery_required');
        }
        if (recoveryStore && !recoveryConflict && recoveryApi) {
          recoveryController = recoveryApi.createRecoveryController({
            store: recoveryStore,
            principalKey: bootstrap.recoveryPrincipalKey,
            projectId: session.projectId,
            getBaseRevision: () => storage?.getConfirmedRevision() ?? bootstrap.draftRevision,
            captureRecoverySnapshot: async () => {
              if (!vm || typeof vm.toJSON !== 'function' || !Array.isArray(vm.assets)) {
                throw failure('recovery_vm_unavailable');
              }
              const projectJson = JSON.parse(vm.toJSON());
              const assets = await storage.captureRecoveryAssets(projectJson, vm.assets);
              return { projectJson, assets };
            },
            onState: ({ state: recoveryState }) => setRecoveryState(recoveryState),
          });
        }
        if (bootstrap.hasProjectJson) {
          await storage.prepareProjectAssets();
        }
        if (disposed) return;

        if (session.mode === 'player' && session.assetScope === 'publication') {
          // Fit pinned native stage DOM without restarting the VM on resize.
          // One scale maps its 480x360 monitor coordinates; controls remain unscaled.
          shell.dataset.publicPlayer = 'true';
          let fittedScale = 0;
          const fit = () => {
            if (disposed || !shell.style) return;
            const width = Math.max(0, shell.clientWidth - 8);
            const height = Math.max(0, shell.clientHeight - 64);
            if (!width || !height) return;
            const scale = Math.min(width / 480, height / 360);
            if (scale === fittedScale) return;
            fittedScale = scale;
            shell.style.setProperty('--asa-player-width', `${480 * scale}px`);
            shell.style.setProperty('--asa-player-height', `${360 * scale}px`);
            shell.style.setProperty('--asa-player-scale', String(scale));
            // Native mouse/touch coordinate caches listen to this standard event.
            // The unchanged-scale guard prevents a recursive fit/resize cycle.
            globalThis.window?.dispatchEvent?.(new Event('resize'));
          };
          const observer = globalThis.ResizeObserver ? new globalThis.ResizeObserver(fit) : null;
          observer?.observe(shell);
          globalThis.window?.addEventListener('resize', fit);
          fit();
          disposePlayerFit = () => {
            observer?.disconnect();
            globalThis.window?.removeEventListener('resize', fit);
            delete shell.dataset.publicPlayer;
          };
        }

        state = new standalone.EditorState(
          {
            isPlayerOnly: session.mode === 'player',
            ...(session.assetScope === 'publication' ? { isEmbedded: true } : {}),
            showTelemetryModal: false,
          },
          () => ({ storage }),
        );
        standalone.setAppElement(container);
        root = standalone.createStandaloneRoot(state, container);
        root.render({
          projectId: session.projectId,
          canSave: session.mode === 'editor',
          canCreateNew: session.mode === 'editor',
          ...(session.mode === 'player' ? { cloudHost: null, hasCloudPermission: false } : {}),
          showSaveNow: false,
          autoSaveIntervalSecs,
          logo: './asa-lab-scratch-wordmark.svg',
          onClickLogo() {
            if (!disposed && session.mode === 'editor') onHomeRequest?.();
          },
          onSetProjectSaver(projectSaver) {
            upstreamProjectSaver = typeof projectSaver === 'function' ? projectSaver : null;
          },
          onUpdateProjectThumbnail(projectId, imageBlob) {
            if (session.mode !== 'editor') return;
            const sourceRevision = storage.getConfirmedRevision();
            if (
              disposed ||
              String(projectId ?? '') !== String(session.projectId) ||
              storage.getDurableProjectGeneration() < projectGeneration ||
              !Number.isSafeInteger(sourceRevision) ||
              sourceRevision < 1
            ) {
              return;
            }
            void prepareThumbnailDataUrl(imageBlob)
              .then((imageDataUrl) => {
                if (!disposed && imageDataUrl) onThumbnailReady?.(sourceRevision, imageDataUrl);
              })
              .catch(() => undefined);
          },
          onVmInit(instance) {
            vm = instance;
            if (disposed) {
              disposeVm();
              return;
            }
            vm.on('PROJECT_CHANGED', changed);
            vm.on('PROJECT_RUN_START', running);
            vm.on('PROJECT_RUN_STOP', stopped);
          },
          onProjectLoaded() {
            if (disposed) {
              disposeVm();
              return;
            }
            if (initialProjectLoadedHandled) return;
            initialProjectLoadedHandled = true;
            void restoreRecoveredProject();
          },
        });
      } catch (error) {
        if (disposed) return;
        dispose();
        throw error;
      }
    };

    const waitForUpstreamSaveable = (signal) =>
      new Promise((resolve) => {
        const currentStore = state?.store;
        if (signal.aborted || !currentStore || typeof currentStore.subscribe !== 'function') {
          resolve(false);
          return;
        }
        let unsubscribe = null;
        const finish = (ready) => {
          unsubscribe?.();
          signal.removeEventListener('abort', abort);
          resolve(ready);
        };
        const abort = () => finish(false);
        const check = () => {
          if (disposed) {
            finish(false);
            return;
          }
          if (storage.getDurableProjectGeneration() >= projectGeneration) {
            finish(true);
            return;
          }
          const gui = currentStore.getState()?.scratchGui;
          if (
            gui?.projectChanged === true &&
            gui?.projectState?.loadingState === 'SHOWING_WITH_ID'
          ) {
            finish(true);
          }
        };
        signal.addEventListener('abort', abort, { once: true });
        unsubscribe = currentStore.subscribe(check);
        check();
      });

    const waitForUpstreamSaverRearmAfter = (afterSequence, signal) => {
      if (upstreamSaverRearmSequence > afterSequence) return Promise.resolve(true);
      if (disposed || signal.aborted) return Promise.resolve(false);
      return new Promise((resolve) => {
        const waiter = {
          afterSequence,
          resolve(ready) {
            upstreamSaverRearmWaiters.delete(waiter);
            signal.removeEventListener('abort', abort);
            resolve(ready);
          },
        };
        const abort = () => waiter.resolve(false);
        upstreamSaverRearmWaiters.add(waiter);
        signal.addEventListener('abort', abort, { once: true });
      });
    };

    const saveBeforeExit = () => {
      if (saveBeforeExitPromise) return saveBeforeExitPromise;
      const timeout = new AbortController();
      saveBeforeExitController = timeout;
      const timer = globalThis.setTimeout(() => timeout.abort(), 30_000);
      const unavailable = () => ({
        ok: false,
        reason: !disposed && timeout.signal.aborted ? 'save_exit_timeout' : 'editor_not_ready',
      });
      saveBeforeExitPromise = (async () => {
        if (disposed || !loaded || !vm || session.mode !== 'editor') {
          return unavailable();
        }
        while (!disposed && !timeout.signal.aborted) {
          if (storage.getDurableProjectGeneration() >= projectGeneration) {
            return {
              ok: true,
              revision: storage.getConfirmedRevision(),
              savedGeneration: storage.getDurableProjectGeneration(),
            };
          }
          if (!(await waitForUpstreamSaveable(timeout.signal))) {
            return unavailable();
          }
          if (storage.getDurableProjectGeneration() >= projectGeneration) continue;
          if (typeof upstreamProjectSaver !== 'function') {
            return { ok: false, reason: 'upstream_saver_unavailable' };
          }
          const sequence = storage.getUpstreamSaveSequence();
          const rearmSequence = upstreamSaverRearmSequence;
          upstreamProjectSaver();
          const outcome = await storage.waitForUpstreamSaveAfter(sequence, timeout.signal);
          if (!outcome?.ok) {
            return { ok: false, reason: outcome?.reason || 'save_failed' };
          }
          if (Number.isSafeInteger(outcome.revision)) {
            shell.dataset.draftRevision = String(outcome.revision);
          }
          if (
            Number.isSafeInteger(outcome.savedGeneration) &&
            Number.isSafeInteger(outcome.latestGeneration) &&
            outcome.latestGeneration > outcome.savedGeneration &&
            !(await waitForUpstreamSaverRearmAfter(rearmSequence, timeout.signal))
          ) {
            return unavailable();
          }
        }
        return unavailable();
      })().finally(() => {
        globalThis.clearTimeout(timer);
        saveBeforeExitController = null;
        saveBeforeExitPromise = null;
      });
      return saveBeforeExitPromise;
    };

    const startup = start();
    return { dispose, flushRecovery, saveBeforeExit, startup };
  }

  globalThis.AsaBlocksEditor = { mountEditor };
})();
