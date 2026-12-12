import { SettingsForm } from '../ui/SettingsForm.tsx'
import { SettingsValueField } from '../ui/SettingsValueField.tsx'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { AuthoringToolSettings } from './AuthoringToolSettings.tsx'
import { AssistantSettings } from './AssistantSettings.tsx'
import { CatalogueSettings } from './CatalogueSettings.tsx'
import { OffloadSettings } from './OffloadSettings.tsx'
import { SetupNotice } from './SetupNotice.tsx'
import { SyncSettings } from './SyncSettings.tsx'
import { WorkflowPicker } from '../widgets/workflow-picker/WorkflowPicker.tsx'
import { formLabels } from './locales.ts'
import type { RoleplaySettingsFace } from './settings-controller.ts'
import { CalibrationCard } from './CalibrationCard.tsx'

export type RoleplaySectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'roleplay.settings'>
  & InjectFace<RoleplaySettingsFace>

export function RoleplaySection(props: RoleplaySectionProps) {
  const { t } = props
  const state = props.useRoleplaySettings(snapshot => snapshot)
  return (
    <div>
      <h2>{t('title')}</h2>
      <p>{t('description')}</p>
      <SetupNotice t={t} />
      <CalibrationCard text={props.calibrationText} current={state.performance} writable={state.writable} apply={props.applyPerformance} />
      <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
        <SettingsValueField
          id="roleplay-root-path"
          label={t('rootPath')}
          hint={t('rootPathHint')}
          placeholder={t('rootPathPlaceholder')}
          overriddenLabel={t('overridden')}
          resetLabel={t('reset')}
          invalidLabel={t('invalid')}
          disabled={!state.writable}
          {...state.rootPath}
          onEdit={(text) => { props.edit('rootPath', text) }}
          onReset={() => { props.resetField('rootPath') }}
        />
        <CatalogueSettings t={t} text={state.catalogues.text} disabled={!state.writable} onEdit={(text) => { props.edit('catalogues', text) }} />
        <SyncSettings t={t} text={state.sync.text} disabled={!state.writable} onEdit={(text) => { props.edit('sync', text) }} />
        <OffloadSettings t={t} text={state.offload.text} disabled={!state.writable} onEdit={(text) => { props.edit('offload', text) }} />
        <AssistantSettings t={t} group="assistants" fields={state.assistants} disabled={!state.writable} onEdit={(field, text) => { props.edit(field, text) }} onReset={(field) => { props.resetField(field) }} />
        <AssistantSettings t={t} group="limits" fields={state.assistants} disabled={!state.writable} onEdit={(field, text) => { props.edit(field, text) }} onReset={(field) => { props.resetField(field) }} />
        <AuthoringToolSettings t={t} text={state.authoringTools.text} disabled={!state.writable} onEdit={(text) => { props.edit('authoringTools', text) }} />
      </SettingsForm>
      <WorkflowPicker scope={{ kind: 'root' }} t={t} />
    </div>
  )
}
