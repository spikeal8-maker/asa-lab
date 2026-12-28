import { AI_TOOL_IDS, type AiToolId } from './ai-tools.js';

/** Public chat feedback never includes provider diagnostics or connection details. */
export const AI_TEXT_UNAVAILABLE = 'Извините, текстовая модель сейчас недоступна.';
export const AI_IMAGE_UNAVAILABLE = 'Извините, генератор изображений сейчас недоступен.';
export const AI_SEARCH_UNAVAILABLE = 'Извините, интернет-поиск сейчас недоступен.';

const tooLong =
  'Достигнут лимит ответа. Попросите создать компактную версию и добавляйте детали по шагам.';
const timeout = 'Время ожидания ответа истекло. Проверьте последние сообщения и сохранённые файлы.';
const disconnected = 'Ответ прервался. Проверьте, какая часть сохранилась, и попросите продолжить.';
const refused = 'Модель отклонила запрос. Попробуйте другую модель или упростите задачу.';
const inputLimit = 'Запрос слишком длинный. Сократите вложения или начните новый чат.';
const quota = 'Лимит использования ИИ исчерпан. Обратитесь к администратору.';
const busy = 'Слишком много запросов. Повторите попытку позже.';
const unavailable = 'Выбранная модель недоступна. Выберите другую модель.';
const notices: Readonly<Record<string, string>> = {
  ai_output_limit: tooLong,
  ai_input_limit: inputLimit,
  ai_llamacpp_context_exceeded: inputLimit,
  ai_provider_timeout: timeout,
  ai_llamacpp_timeout: timeout,
  ai_ollama_timeout: timeout,
  ai_tool_call_invalid:
    'Модель неверно вызвала инструмент. Проверьте последнюю версию файла и попросите выполнить одно изменение.',
  ai_response_empty: 'Модель вернула пустой ответ. Попробуйте другую модель.',
  ai_response_incomplete: disconnected,
  ai_stream_interrupted: disconnected,
  ai_provider_invalid_request: refused,
  ai_provider_invalid_parameters: refused,
  ai_provider_rate_limit: busy,
  ai_rate_limit: 'Исчерпан часовой лимит сообщений этого профиля. Попробуйте позже.',
  ai_budget_exhausted: quota,
  ai_platform_quota_exhausted: quota,
  ai_paid_limit: quota,
  ai_budget_pending: 'Расход предыдущего запроса ещё уточняется. Попробуйте позже.',
  ai_usage_unavailable: 'Не удалось подтвердить учёт запроса. Проверьте историю чата.',
  ai_provider_model_unavailable: unavailable,
  ai_model_unavailable: unavailable,
  ai_model_invalid: unavailable,
  ai_model_not_allowed: unavailable,
  ai_provider_authentication_failed: unavailable,
  ai_provider_access_denied: unavailable,
  ai_provider_insufficient_balance: unavailable,
};
export function isAiChatNotice(value: string): boolean {
  return [
    AI_TEXT_UNAVAILABLE,
    AI_IMAGE_UNAVAILABLE,
    AI_SEARCH_UNAVAILABLE,
    ...Object.values(notices),
  ].includes(value);
}

export function aiPublicErrorMessage(code: string, fallback = AI_TEXT_UNAVAILABLE): string {
  if (Object.hasOwn(notices, code)) return notices[code]!;
  if (/^ai_image_(?!input_invalid|not_found|denied|cancelled|conflict)/.test(code))
    return AI_IMAGE_UNAVAILABLE;
  if (/^ai_(web_search|search|weather)_/.test(code)) return AI_SEARCH_UNAVAILABLE;
  if (
    /^ai_(provider|ollama|llamacpp|model|response|stream|key|encryption|budget|paid|native_tools|tool_call|usage)_/.test(
      code,
    ) ||
    ['ai_disabled', 'ai_paid_limit', 'ai_rate_limit', 'ai_platform_quota_exhausted'].includes(code)
  )
    return AI_TEXT_UNAVAILABLE;
  return fallback;
}

export const AI_CHAT_TOOLS = AI_TOOL_IDS;
export interface AiPreviewResult {
  readonly status:
    | 'ok'
    | 'skipped'
    | 'syntax'
    | 'initializer'
    | 'reference'
    | 'type'
    | 'null'
    | 'rejected'
    | 'dependency'
    | 'runtime'
    | 'unavailable';
  readonly line?: number;
}
export type AiChatTool = AiToolId;
export interface AiToolActivity {
  readonly tool: AiChatTool;
  readonly state: 'running' | 'complete';
  readonly fileRead?: { readonly name: string; readonly version: number };
}
export function isAiToolActivity(value: unknown): value is AiToolActivity {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (
    !AI_CHAT_TOOLS.includes(v['tool'] as AiChatTool) ||
    (v['state'] !== 'running' && v['state'] !== 'complete')
  )
    return false;
  if (!Object.hasOwn(v, 'fileRead')) return Object.keys(v).length === 2;
  if (
    Object.keys(v).length !== 3 ||
    v['tool'] !== 'read_working_file' ||
    v['state'] !== 'complete' ||
    !v['fileRead'] ||
    typeof v['fileRead'] !== 'object'
  )
    return false;
  const { name, version } = v['fileRead'] as Record<string, unknown>;
  return (
    Object.keys(v['fileRead']).length === 2 &&
    typeof name === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(name) &&
    !name.includes('..') &&
    typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version > 0
  );
}
export const AI_TOOL_ACTIVITY_LABELS: Readonly<Record<AiChatTool, string>> = {
  web_search: 'Ищу информацию…',
  image_search: 'Ищу изображения…',
  weather: 'Проверяю погоду…',
  read_page: 'Читаю выбранные страницы…',
  generate_image: 'Подготавливаю изображение…',
  create_working_file: 'Создаю файл…',
  read_working_file: 'Читаю рабочий файл…',
  edit_working_file: 'Обновляю файл…',
};
