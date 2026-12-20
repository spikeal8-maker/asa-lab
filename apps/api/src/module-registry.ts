import { CHESS_MODULE } from '@asa-lab/chess';
import { CHECKERS_MODULE } from '@asa-lab/checkers';
import { ELECTRONICS_MODULE } from '@asa-lab/electronics';
import { THREE_D_MODULE } from '@asa-lab/three-d';
import { ROBOTICS_MODULE } from '@asa-lab/robotics';
import {
  ModuleRegistry,
  defineFutureModule,
  type ModuleManifestV1,
  type RegisteredModule,
} from '@asa-lab/module-sdk';
import { BLOCKS_MODULE } from '@asa-lab/blocks';
import { cadModule } from './cad-module.js';

function future(manifest: Omit<ModuleManifestV1, 'availability'>): RegisteredModule {
  return defineFutureModule({ ...manifest, availability: 'coming_soon' });
}

const FUTURE_MODULES: readonly RegisteredModule[] = [
  future({
    moduleKey: 'drawing',
    moduleVersion: '0.1.0',
    displayName: 'Рисование и черчение',
    shortDescription: 'Векторные работы, технические документы и размеры.',
    defaultProjectTitlePrefix: 'Чертёж',
    projectType: 'vector-document',
    schemaVersion: 1,
    editorRoute: '/projects/:projectId/drawing',
    viewerRoute: '/view/projects/:versionId/drawing',
    safeModeSupported: true,
    previewKind: 'drawing',
    iconKey: 'drawing',
    categories: ['design', 'creative'],
    learningCapabilities: {
      assignable: false,
      editableEvidence: false,
      submitProjectVersion: false,
      preview: 'none',
    },
  }),
];

/** One server-side source of truth for the create chooser and project core. */
export function createApiModuleRegistry(cadEnabled = false): ModuleRegistry {
  return new ModuleRegistry([
    ELECTRONICS_MODULE,
    CHESS_MODULE,
    CHECKERS_MODULE,
    THREE_D_MODULE,
    cadModule(cadEnabled),
    BLOCKS_MODULE,
    ROBOTICS_MODULE,
    ...FUTURE_MODULES,
  ]);
}
