import type { Dictionaries } from '../i18n.ts'

export type CalibrationKey = 'title' | 'help' | 'start' | 'quick' | 'full' | 'model' | 'reasoning' | 'none' | 'close' | 'stop' | 'running' | 'failed' | 'result' | 'current' | 'suggested' | 'apply' | 'applying' | 'applied' | 'characters' | 'working' | 'retain' | 'background' | 'backgroundAdvisory' | 'futureStories'

const en: Record<CalibrationKey, string> = {
  title: 'Calibrate this deployment', help: 'Measures the selected language model with synthetic text. It does not read a story. The model will be busy while this runs.', start: 'Start calibration', quick: 'Quick', full: 'Full', model: 'Model', reasoning: 'Thinking level', none: 'Default', close: 'Close', stop: 'Stop', running: '{completed} of {total}: {step}', failed: 'Calibration failed: {message}', result: 'Suggested defaults', current: 'Current', suggested: 'Suggested', apply: 'Apply selected', applying: 'Applying…', applied: 'The selected defaults were applied.', characters: 'Character requests at once', working: 'Working conversation tokens', retain: 'Conversation retained after folding', background: 'Concurrent background work', backgroundAdvisory: 'Advisory only until a foreground/background workload is measured.', futureStories: 'These profile defaults are copied into new stories. Existing stories keep their own settings.',
}
const zh: Record<CalibrationKey, string> = {
  title: '校准此部署', help: '用合成文本测量所选语言模型，不会读取任何故事。运行期间模型会很忙。', start: '开始校准', quick: '快速', full: '完整', model: '模型', reasoning: '思考级别', none: '默认', close: '关闭', stop: '停止', running: '已完成 {completed}/{total}：{step}', failed: '校准失败：{message}', result: '建议的默认值', current: '当前值', suggested: '建议值', apply: '应用所选项', applying: '正在应用…', applied: '已应用所选默认值。', characters: '同时运行的角色请求', working: '工作对话令牌数', retain: '折叠后保留的对话比例', background: '并发后台工作', backgroundAdvisory: '在测量前台与后台混合负载之前，仅作为参考，不可应用。', futureStories: '这些配置默认值会复制到新故事；现有故事保留自己的设置。',
}

export const calibrationDictionaries: Dictionaries<CalibrationKey> = { en, zh, ja: en, es: en, fr: en, de: en, ru: en, pt: en }

