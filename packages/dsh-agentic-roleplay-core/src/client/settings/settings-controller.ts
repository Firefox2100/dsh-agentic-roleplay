import type { SnapshotStore } from '../store.ts'
import { authoringToolsField, cataloguesField, type CatalogueRow } from './catalogues.ts'
import type { SyncConfig } from '../../shared/sync.ts'
import { syncField } from './sync.ts'
import { offloadField } from './offload.ts'
import type { OffloadConfig } from '../../shared/offload.ts'
import { ASSISTANT_FIELDS, assistantFields, type AssistantField, type AssistantSettings } from './assistants.ts'
import { SettingsFormModel, settingsTextField, type SettingsFieldState, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell } from '../ui/settings-form.ts'
import { DEFAULT_PERFORMANCE, type PerformanceDefaults } from '../../shared/calibration.ts'
import type { CalibrationKey } from './calibration-locales.ts'
export interface RoleplaySettings extends AssistantSettings {
  rootPath?: string
  catalogues?: CatalogueRow[]
  authoringTools?: Record<string, Record<string, boolean>>
  sync?: SyncConfig
  offload?: OffloadConfig
  performanceDefaults?: PerformanceDefaults
}

export interface RoleplaySettingsState extends SettingsFormShell {
  rootPath: SettingsFieldState
  catalogues: SettingsFieldState
  authoringTools: SettingsFieldState
  sync: SettingsFieldState
  offload: SettingsFieldState
  assistants: Record<AssistantField, SettingsFieldState>
  performance: PerformanceDefaults
}

export interface RoleplaySettingsFace extends SettingsFormActions {
  hooks: {
    /** Bound by the renderer as `useRoleplaySettings`. */
    roleplaySettings: SnapshotStore<RoleplaySettingsState>
  }
  calibrationText: (key: CalibrationKey, variables?: Record<string, string | number>) => string
  applyPerformance: (values: Partial<PerformanceDefaults>) => Promise<boolean>
}

/** Stages the role play settings form over the host plugin's configuration entry. */
export class RoleplaySettingsController {
  private readonly form: SettingsFormModel<RoleplaySettings>
  private readonly store: SnapshotStore<RoleplaySettingsState>

  constructor(private readonly scope: SettingsFormScope<RoleplaySettings>, private readonly calibrationText: RoleplaySettingsFace['calibrationText']) {
    this.form = new SettingsFormModel(scope, [settingsTextField('rootPath'), cataloguesField, authoringToolsField, syncField, offloadField, ...assistantFields])
    this.store = this.form.bind(() => ({
      ...this.form.shell(),
      rootPath: this.form.field('rootPath'),
      catalogues: this.form.field('catalogues'),
      authoringTools: this.form.field('authoringTools'),
      sync: this.form.field('sync'),
      offload: this.form.field('offload'),
      assistants: Object.fromEntries(ASSISTANT_FIELDS.map(spec => [spec.field, this.form.field(spec.field)])) as Record<AssistantField, SettingsFieldState>,
      performance: this.scope.getSnapshot().value?.performanceDefaults ?? DEFAULT_PERFORMANCE,
    }))
  }

  inject(): RoleplaySettingsFace {
    return {
      hooks: { roleplaySettings: this.store }, ...this.form.actions(), calibrationText: this.calibrationText,
      applyPerformance: async values => {
        const revision = this.scope.getSnapshot().revision
        return await this.scope.mutate(Object.entries(values).map(([key, value]) => ({ op: 'set' as const, path: ['performanceDefaults', key], value })), revision)
      },
    }
  }

  dispose(): void {
    this.form.dispose()
  }
}
