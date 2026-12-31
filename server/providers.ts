import crypto from 'crypto';
import { getEnv } from './env';
import { getProviderKey } from './provider-keys';
import { buildChatSystemInstruction, executeChatTurn, getGeminiConfig, type ChatMessage, type StudyMode } from './gemini';
import { extractQuizJsonText, extractWhiteboardJsonText } from './ollama';

// Timeout for one remote provider call. A hung provider must not block the next one.
const PROVIDER_TIMEOUT_MS = 45_000;
// HTTP statuses that must trigger the next provider (quota, missing model, bad gateway, busy, timeout).
const FAILOVER_STATUSES = new Set([401, 403, 404, 408, 429, 502, 503, 504]);

export type TaskType = 'vision' | 'reasoning' | 'fast';

export class ProviderError extends Error {
  readonly failover: boolean;

  constructor(message: string, failover: boolean) {
    super(message);
    this.name = 'ProviderError';
    this.failover = failover;
  }
}

interface ProviderConfig {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  supportsVision: boolean;
}

function readEnv(name: string, fallback = ''): string {
  const value = getEnv(name);
  return value || fallback;
}

function readList(name: string, fallback: string[]): string[] {
  const raw = readEnv(name);
  if (!raw) return fallback;
  const list = raw.split(',').map((item) => item.trim()).filter(Boolean);
  return list.length > 0 ? list : fallback;
}

// Remove anything that looks like a key before an error text reaches a log or the client.
function redact(text: string, apiKey?: string): string {
  let safe = text
    .replace(/nvapi-[A-Za-z0-9_-]{10,}/g, '[REDACTED]')
    .replace(/sk-or-[A-Za-z0-9_-]{10,}/g, '[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]')
    .replace(/AQ\.[A-Za-z0-9_-]{16,}/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  if (apiKey && apiKey.length >= 6) safe = safe.split(apiKey).join('[REDACTED]');
  return safe;
}

function keyFingerprint(key: string): string {
  return key ? crypto.createHash('sha256').update(key).digest('hex').slice(0, 8) : '';
}

export function getNvidiaConfig(): { apiKey: string; fastApiKey: string; baseUrl: string; reasoningModel: string; fastModel: string } {
  const apiKey = readEnv('NVIDIA_API_KEY') || getProviderKey('nvidia');
  return {
    apiKey,
    // Fast calls use their own key when it exists. Otherwise they reuse the main NVIDIA key.
    fastApiKey: readEnv('NVIDIA_FAST_API_KEY') || getProviderKey('nvidiaFast') || apiKey,
    baseUrl: readEnv('NVIDIA_BASE_URL', 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, ''),
    reasoningModel: readEnv('NVIDIA_REASONING_MODEL', 'nvidia/nemotron-3-ultra-550b-a55b'),
    fastModel: readEnv('NVIDIA_FAST_MODEL', 'nvidia/nemotron-3.5-lightning-30b-a3b'),
  };
}

export function getOpenRouterConfig(): { apiKey: string; baseUrl: string; models: Record<TaskType, string[]> } {
  return {
    apiKey: readEnv('OPENROUTER_API_KEY') || getProviderKey('openrouter'),
    baseUrl: readEnv('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
    models: {
      vision: readList('OPENROUTER_VISION_MODELS', [
        'nvidia/nemotron-3.5-super-vl:free',
        'google/gemma-4-31b-it:free',
        'openrouter/free',
      ]),
      reasoning: readList('OPENROUTER_REASONING_MODELS', [
        'nvidia/nemotron-3-ultra-550b-a55b:free',
        'prime-intellect/intellect-4:free',
        'openrouter/free',
      ]),
      fast: readList('OPENROUTER_FAST_MODELS', [
        'nvidia/nemotron-3.5-lightning:free',
        'google/gemma-4-26b-a4b-it:free',
        'openrouter/free',
      ]),
    },
  };
}

export function getSecondaryFallbackConfig(): { apiKey: string; model: string } {
  return {
    apiKey: readEnv('SECONDARY_FALLBACK_KEY') || getProviderKey('secondary'),
    model: readEnv('SECONDARY_FALLBACK_MODEL', readEnv('GEMINI_MODEL', 'gemini-3.5-flash-lite')),
  };
}

export function getProviderStatus() {
  const nvidia = getNvidiaConfig();
  const openrouter = getOpenRouterConfig();
  const secondary = getSecondaryFallbackConfig();
  return {
    gemini: { configured: getGeminiConfig().configured },
    openrouter: { configured: Boolean(openrouter.apiKey), models: openrouter.models },
    nvidia: {
      configured: Boolean(nvidia.apiKey),
      fastConfigured: Boolean(nvidia.fastApiKey),
      reasoningModel: nvidia.reasoningModel,
      fastModel: nvidia.fastModel,
    },
    secondaryFallback: {
      configured: Boolean(secondary.apiKey),
      model: secondary.model,
      // Only a short hash, never the key itself.
      fingerprint: keyFingerprint(secondary.apiKey),
    },
  };
}

function containsImage(messages: ChatMessage[]): boolean {
  return messages.some((message) => {
    const attachments = [
      ...(message.attachments || []),
      ...(message.attachment ? [message.attachment] : []),
    ];
    return attachments.some((item) => item.mimeType.startsWith('image/') && item.dataBase64);
  });
}

const FAST_ACTION_PATTERN = /(πιο απλ|απλούστερ|simpler|παράδειγμα|example|κουίζ|quiz)/iu;

/**
 * Chooses the task type for routing.
 * vision: the request has an image. reasoning: math/physics or the study board. fast: everything else and the quick buttons.
 */
export function classifyTaskType({ messages, mode = 'general' }: { messages: ChatMessage[]; mode?: StudyMode }): TaskType {
  if (containsImage(messages)) return 'vision';
  if (mode === 'vision') return 'vision';
  if (mode === 'quiz') return 'fast';
  if (mode === 'math_physics' || mode === 'whiteboard') return 'reasoning';
  const lastUserText = [...messages].reverse().find((message) => message.role === 'user')?.text || '';
  if (FAST_ACTION_PATTERN.test(lastUserText)) return 'fast';
  return 'fast';
}

type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

function toOpenAIMessages(messages: ChatMessage[], systemInstruction: string, allowImages: boolean) {
  const result: Array<{ role: 'system' | 'user' | 'assistant'; content: string | ContentPart[] }> = [
    { role: 'system', content: systemInstruction },
  ];
  const push = (role: 'user' | 'assistant', content: string | ContentPart[]) => {
    const previous = result[result.length - 1];
    if (previous && previous.role === role && typeof previous.content === 'string' && typeof content === 'string') {
      previous.content = `${previous.content}\n\n${content}`;
    } else {
      result.push({ role, content });
    }
  };

  for (const message of messages) {
    if (!message) continue;
    if (message.text?.startsWith('⚠️ [Σφάλμα') || message.text?.startsWith('[Σφάλμα')) continue;
    const text = message.text?.trim() || '';
    const attachments = [
      ...(message.attachments || []),
      ...(message.attachment ? [message.attachment] : []),
    ].filter((item) => item.mimeType.startsWith('image/') && item.dataBase64);
    if (!text && attachments.length === 0) continue;
    if (message.role !== 'user') {
      if (text) push('assistant', text);
      continue;
    }
    if (allowImages && attachments.length > 0) {
      const parts: ContentPart[] = [];
      if (text) parts.push({ type: 'text', text });
      for (const attachment of attachments) {
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${attachment.mimeType};base64,${attachment.dataBase64}` },
        });
      }
      result.push({ role: 'user', content: parts });
    } else if (text) {
      push('user', text);
    }
  }
  while (result.length > 1 && result[result.length - 1].role === 'assistant') result.pop();
  return result.length > 1 ? result : [];
}

async function runOpenAICompatible({
  config,
  messages,
  systemInstruction,
  mode,
  disableThinking = false,
}: {
  config: ProviderConfig;
  messages: ChatMessage[];
  systemInstruction?: string;
  mode: StudyMode;
  disableThinking?: boolean;
}) {
  const fullSystemInstruction = buildChatSystemInstruction({ messages, systemInstruction, mode });
  const contents = toOpenAIMessages(messages, fullSystemInstruction, config.supportsVision);
  if (contents.length === 0) {
    throw new ProviderError('Δεν υπάρχει έγκυρο μήνυμα χρήστη για αποστολή.', false);
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: contents,
        temperature: 0.2,
        top_p: 0.9,
        max_tokens: mode === 'whiteboard' || mode === 'quiz' ? 1600 : 900,
        stream: false,
        // Ask the provider to skip hidden thinking for quick answers when it is supported.
        ...(disableThinking && config.name === 'OpenRouter' ? { reasoning: { enabled: false } } : {}),
        ...(disableThinking && config.name !== 'OpenRouter' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeout);
    const timedOut = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProviderError(
      timedOut
        ? `Η σύνδεση με ${config.name} (${config.model}) ξεπέρασε τα ${Math.round(PROVIDER_TIMEOUT_MS / 1000)} δευτερόλεπτα.`
        : `Αποτυχία σύνδεσης με ${config.name}: ${redact(detail, config.apiKey)}`,
      true,
    );
  }
  clearTimeout(timeout);

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const detail = typeof data?.error?.message === 'string'
      ? data.error.message
      : typeof data?.detail === 'string'
        ? data.detail
        : typeof data?.error === 'string'
          ? data.error
          : `HTTP ${response.status}`;
    const failover = response.status !== 400 && (FAILOVER_STATUSES.has(response.status) || response.status >= 500);
    throw new ProviderError(`Σφάλμα ${config.name} (${response.status}): ${redact(detail, config.apiKey)}`, failover);
  }

  const message = data?.choices?.[0]?.message;
  const content = message?.content;
  const rawText = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part: any) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : '')).join('')
      : '';
  // Reasoning models may wrap hidden thoughts. Keep only the final answer.
  const text = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
  if (!text) {
    throw new ProviderError(`Ο ${config.name} δεν έστειλε κείμενο απάντησης.`, true);
  }

  let finalText = text;
  if (mode === 'whiteboard') {
    const boardJson = extractWhiteboardJsonText(text);
    if (!boardJson) {
      throw new ProviderError(`Ο ${config.name} δεν έδωσε έγκυρο πίνακα.`, true);
    }
    finalText = boardJson;
  } else if (mode === 'quiz') {
    const quizJson = extractQuizJsonText(text);
    if (!quizJson) {
      throw new ProviderError(`Ο ${config.name} δεν έδωσε έγκυρο κουίζ.`, true);
    }
    finalText = `\`\`\`quiz\n${quizJson}\n\`\`\``;
  }

  return {
    text: finalText,
    modelUsed: typeof data?.model === 'string' && data.model ? data.model : config.model,
    keySwitched: false,
    provider: config.name,
    durationMs: Date.now() - startedAt,
  };
}

async function runGeminiWithKey({
  apiKey,
  model,
  messages,
  systemInstruction,
  mode,
}: {
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  systemInstruction?: string;
  mode: StudyMode;
}): Promise<string> {
  const startedAt = Date.now();
  const systemText = buildChatSystemInstruction({ messages, systemInstruction, mode });
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }> = [];
  for (const message of messages) {
    if (!message || message.text?.startsWith('⚠️ [Σφάλμα') || message.text?.startsWith('[Σφάλμα')) continue;
    const text = message.text?.trim() || '';
    const attachments = [
      ...(message.attachments || []),
      ...(message.attachment ? [message.attachment] : []),
    ].filter((item) => item.mimeType.startsWith('image/') && item.dataBase64);
    if (!text && attachments.length === 0) continue;
    const role = message.role === 'user' ? 'user' : 'model';
    const parts = [
      ...(text ? [{ text }] : []),
      ...attachments.map((attachment) => ({ inlineData: { mimeType: attachment.mimeType, data: attachment.dataBase64 } })),
    ];
    const previous = contents[contents.length - 1];
    if (previous && previous.role === role) previous.parts.push(...parts);
    else contents.push({ role, parts });
  }
  while (contents.length > 0 && contents[contents.length - 1].role === 'model') contents.pop();
  if (contents.length === 0) throw new ProviderError('Δεν υπάρχει έγκυρο μήνυμα χρήστη για αποστολή.', false);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: systemText }] }, contents }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeoutId);
    const timedOut = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    throw new ProviderError(
      timedOut
        ? `Η σύνδεση με SECONDARY_FALLBACK ξεπέρασε τα ${Math.round(PROVIDER_TIMEOUT_MS / 1000)} δευτερόλεπτα.`
        : `Αποτυχία σύνδεσης με SECONDARY_FALLBACK: ${redact(error instanceof Error ? error.message : String(error), apiKey)}`,
      true,
    );
  }
  clearTimeout(timeoutId);
  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail = typeof data?.error?.message === 'string' ? data.error.message : `HTTP ${response.status}`;
    throw new ProviderError(`Σφάλμα SECONDARY_FALLBACK (${response.status}): ${redact(detail, apiKey)}`, true);
  }
  const raw = (data?.candidates?.[0]?.content?.parts || []).map((part: any) => part?.text || '').join('');
  const text = typeof raw === 'string' ? raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim() : '';
  if (!text) throw new ProviderError('Ο SECONDARY_FALLBACK δεν έστειλε κείμενο απάντησης.', true);
  return text;
}

/** Small test call used by the health endpoint. Never returns or logs the key. */
export async function checkSecondaryFallback() {
  const { apiKey, model } = getSecondaryFallbackConfig();
  if (!apiKey) return { configured: false, ok: false, model, fingerprint: '', detail: 'Δεν έχει οριστεί SECONDARY_FALLBACK_KEY.' };
  const startedAt = Date.now();
  try {
    await runGeminiWithKey({
      apiKey,
      model,
      messages: [{ role: 'user', text: 'Απάντησε με μία μόνο λέξη: εντάξει' }],
      mode: 'general',
    });
    return { configured: true, ok: true, model, fingerprint: keyFingerprint(apiKey), durationMs: Date.now() - startedAt };
  } catch (error) {
    return {
      configured: true,
      ok: false,
      model,
      fingerprint: keyFingerprint(apiKey),
      durationMs: Date.now() - startedAt,
      detail: redact(error instanceof Error ? error.message : String(error), apiKey),
    };
  }
}

export type ManualProvider = 'openrouter' | 'nvidia' | 'gemini' | 'secondary';

/** Reads a manual model id like `openrouter:model-name`, `nvidia:model`, `gemini:model` or `secondary:model`. */
export function parseManualModel(modelId: string): { provider: ManualProvider; model: string } | null {
  const raw = (modelId || '').trim();
  const separator = raw.indexOf(':');
  if (separator <= 0) return null;
  const prefix = raw.slice(0, separator).toLowerCase();
  const model = raw.slice(separator + 1).trim();
  if (!model) return null;
  if (prefix !== 'openrouter' && prefix !== 'nvidia' && prefix !== 'gemini' && prefix !== 'secondary') return null;
  return { provider: prefix, model };
}

/**
 * Runs one turn on the exact provider and model the user picked.
 * There is no automatic failover here: a manual choice must answer or fail clearly.
 */
export async function executeManualChatTurn({
  messages,
  modelId,
  useSearchGrounding = false,
  systemInstruction,
  apiIndex,
  apiKeyId,
  mode = 'general',
  beforeGemini,
}: {
  messages: ChatMessage[];
  modelId: string;
  useSearchGrounding?: boolean;
  systemInstruction?: string;
  apiIndex?: number;
  apiKeyId?: string | null;
  mode?: StudyMode;
  beforeGemini?: () => void;
}): Promise<RemoteTurnResult> {
  const turnStartedAt = Date.now();
  const parsed = parseManualModel(modelId);
  if (!parsed) throw new ProviderError('Μη έγκυρη επιλογή μοντέλου.', false);
  const hasImages = containsImage(messages);
  const resolvedTask: TaskType = classifyTaskType({ messages, mode });

  const finish = (result: { text: string; modelUsed: string; keySwitched: boolean; provider: string; apiKeyFingerprint?: string; apiIndex?: number; groundingSources?: Array<{ title?: string; uri?: string }> }): RemoteTurnResult => {
    const durationMs = Date.now() - turnStartedAt;
    return { ...result, taskType: resolvedTask, durationMs, durationSeconds: Math.round(durationMs / 10) / 100 };
  };

  try {
    if (parsed.provider === 'openrouter') {
      const openrouter = getOpenRouterConfig();
      if (!openrouter.apiKey) {
        throw new ProviderError('Το OpenRouter δεν έχει κλειδί. Βάλε OPENROUTER_API_KEY στο .env.', false);
      }
      const result = await runOpenAICompatible({
        config: {
          name: 'OpenRouter',
          baseUrl: openrouter.baseUrl,
          apiKey: openrouter.apiKey,
          model: parsed.model,
          supportsVision: true,
        },
        messages,
        systemInstruction,
        mode,
      });
      return finish({ ...result, apiKeyFingerprint: keyFingerprint(openrouter.apiKey) });
    }

    if (parsed.provider === 'nvidia') {
      const nvidia = getNvidiaConfig();
      const key = nvidia.apiKey || nvidia.fastApiKey;
      if (!key) {
        throw new ProviderError('Το NVIDIA Build δεν έχει κλειδί. Βάλε NVIDIA_API_KEY στο .env.', false);
      }
      if (hasImages) {
        throw new ProviderError('Το NVIDIA Build δεν διαβάζει εικόνες. Επίλεξε μοντέλο OpenRouter ή Gemini για εικόνες.', false);
      }
      const result = await runOpenAICompatible({
        config: {
          name: 'NVIDIA',
          baseUrl: nvidia.baseUrl,
          apiKey: key,
          model: parsed.model,
          supportsVision: false,
        },
        messages,
        systemInstruction,
        mode,
        disableThinking: resolvedTask === 'fast',
      });
      return finish({ ...result, apiKeyFingerprint: keyFingerprint(key) });
    }

    if (parsed.provider === 'gemini') {
      if (!getGeminiConfig().configured) {
        throw new ProviderError('Το Google Gemini δεν έχει κλειδί. Βάλε GEMINI_API_KEY στο .env.', false);
      }
      beforeGemini?.();
      const result = await executeChatTurn({
        messages,
        systemInstruction,
        model: parsed.model,
        modelOverride: parsed.model,
        useSearchGrounding,
        apiIndex,
        apiKeyId,
        mode,
      });
      return finish({
        text: result.text,
        modelUsed: result.modelUsed,
        keySwitched: result.keySwitched,
        provider: 'Google Gemini',
        apiKeyFingerprint: result.apiKeyFingerprint,
        apiIndex: result.apiIndex,
        groundingSources: result.groundingSources,
      });
    }

    const secondary = getSecondaryFallbackConfig();
    if (!secondary.apiKey) {
      throw new ProviderError('Το δεύτερο κλειδί δεν έχει οριστεί. Βάλε SECONDARY_FALLBACK_KEY στο .env.', false);
    }
    const rawText = await runGeminiWithKey({
      apiKey: secondary.apiKey,
      model: parsed.model,
      messages,
      systemInstruction,
      mode,
    });
    let text = rawText;
    if (mode === 'whiteboard') {
      const boardJson = extractWhiteboardJsonText(rawText);
      if (!boardJson) throw new ProviderError('Ο SECONDARY_FALLBACK δεν έδωσε έγκυρο πίνακα.', false);
      text = boardJson;
    } else if (mode === 'quiz') {
      const quizJson = extractQuizJsonText(rawText);
      if (!quizJson) throw new ProviderError('Ο SECONDARY_FALLBACK δεν έδωσε έγκυρο κουίζ.', false);
      text = `\`\`\`quiz\n${quizJson}\n\`\`\``;
    }
    return finish({
      text,
      modelUsed: `secondary:${parsed.model}`,
      keySwitched: false,
      provider: 'SECONDARY_FALLBACK',
      apiKeyFingerprint: keyFingerprint(secondary.apiKey),
    });
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(redact(error instanceof Error ? error.message : String(error)), false);
  }
}

export type RemoteTurnResult = {
  text: string;
  modelUsed: string;
  keySwitched: boolean;
  provider: string;
  taskType: TaskType;
  durationMs: number;
  durationSeconds: number;
  apiKeyFingerprint?: string;
  apiIndex?: number;
  groundingSources?: Array<{ title?: string; uri?: string }>;
};

/**
 * Runs a remote chat turn with automatic failover.
 * Order: OpenRouter (model list for the task type) -> NVIDIA Build (text only) -> Gemini key pool -> SECONDARY_FALLBACK_KEY.
 * Image requests go only to providers that can read images.
 */
export async function executeRemoteChatTurn({
  messages,
  model,
  useSearchGrounding = false,
  systemInstruction,
  apiIndex,
  apiKeyId,
  mode = 'general',
  taskType,
  beforeGemini,
}: {
  messages: ChatMessage[];
  model: string;
  useSearchGrounding?: boolean;
  systemInstruction?: string;
  apiIndex?: number;
  apiKeyId?: string | null;
  mode?: StudyMode;
  taskType?: TaskType;
  beforeGemini?: () => void;
}): Promise<RemoteTurnResult> {
  const turnStartedAt = Date.now();
  const resolvedTask: TaskType = taskType || classifyTaskType({ messages, mode });
  const hasImages = containsImage(messages);
  const errors: string[] = [];
  let attempted = 0;

  const finish = (result: { text: string; modelUsed: string; keySwitched: boolean; provider: string; apiKeyFingerprint?: string; apiIndex?: number; groundingSources?: Array<{ title?: string; uri?: string }> }): RemoteTurnResult => {
    const durationMs = Date.now() - turnStartedAt;
    return {
      ...result,
      taskType: resolvedTask,
      durationMs,
      durationSeconds: Math.round(durationMs / 10) / 100,
    };
  };

  // 1. OpenRouter: try each model of the task type in order.
  const openrouter = getOpenRouterConfig();
  if (openrouter.apiKey) {
    for (const candidateModel of openrouter.models[resolvedTask]) {
      attempted += 1;
      try {
        const result = await runOpenAICompatible({
          config: {
            name: 'OpenRouter',
            baseUrl: openrouter.baseUrl,
            apiKey: openrouter.apiKey,
            model: candidateModel,
            supportsVision: resolvedTask === 'vision',
          },
          messages,
          systemInstruction,
          mode,
          disableThinking: resolvedTask === 'fast',
        });
        return finish({ ...result, apiKeyFingerprint: keyFingerprint(openrouter.apiKey) });
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  // 2. NVIDIA Build: text only. Never for images.
  // reasoning: NVIDIA_API_KEY + NVIDIA_REASONING_MODEL. fast: NVIDIA_FAST_API_KEY (or NVIDIA_API_KEY) + NVIDIA_FAST_MODEL.
  const nvidia = getNvidiaConfig();
  if (resolvedTask !== 'vision') {
    const nvidiaModel = resolvedTask === 'fast' ? nvidia.fastModel : nvidia.reasoningModel;
    const nvidiaKey = resolvedTask === 'fast' ? nvidia.fastApiKey : nvidia.apiKey;
    if (nvidiaKey) {
      attempted += 1;
      try {
        const result = await runOpenAICompatible({
          config: {
            name: 'NVIDIA',
            baseUrl: nvidia.baseUrl,
            apiKey: nvidiaKey,
            model: nvidiaModel,
            supportsVision: false,
          },
          messages,
          systemInstruction,
          mode,
          disableThinking: resolvedTask === 'fast',
        });
        return finish({ ...result, apiKeyFingerprint: keyFingerprint(nvidiaKey) });
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  // 3. Google Gemini key pool (GEMINI_API_KEY, vault keys). Optional.
  if (getGeminiConfig().configured) {
    attempted += 1;
    try {
      beforeGemini?.();
      const result = await executeChatTurn({
        messages,
        systemInstruction,
        model,
        useSearchGrounding,
        apiIndex,
        apiKeyId,
        mode,
      });
      return finish({
        text: result.text,
        modelUsed: result.modelUsed,
        keySwitched: result.keySwitched,
        provider: 'Google Gemini',
        apiKeyFingerprint: result.apiKeyFingerprint,
        apiIndex: result.apiIndex,
        groundingSources: result.groundingSources,
      });
    } catch (error) {
      errors.push(`Gemini: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // 4. Last resort: SECONDARY_FALLBACK_KEY, only after all the others failed.
  const secondary = getSecondaryFallbackConfig();
  if (secondary.apiKey) {
    attempted += 1;
    try {
      const rawText = await runGeminiWithKey({
        apiKey: secondary.apiKey,
        model: secondary.model,
        messages,
        systemInstruction,
        mode,
      });
      let text = rawText;
      if (mode === 'whiteboard') {
        const boardJson = extractWhiteboardJsonText(rawText);
        if (!boardJson) throw new ProviderError('Ο SECONDARY_FALLBACK δεν έδωσε έγκυρο πίνακα.', true);
        text = boardJson;
      } else if (mode === 'quiz') {
        const quizJson = extractQuizJsonText(rawText);
        if (!quizJson) throw new ProviderError('Ο SECONDARY_FALLBACK δεν έδωσε έγκυρο κουίζ.', true);
        text = `\`\`\`quiz\n${quizJson}\n\`\`\``;
      }
      return finish({
        text,
        modelUsed: `secondary:${secondary.model}`,
        keySwitched: false,
        provider: 'SECONDARY_FALLBACK',
        apiKeyFingerprint: keyFingerprint(secondary.apiKey),
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (attempted === 0) {
    throw new Error(
      hasImages
        ? 'Δεν υπάρχει provider που διαβάζει εικόνες. Βάλε OPENROUTER_API_KEY ή GEMINI_API_KEY στο .env.'
        : 'Δεν έχει ρυθμιστεί provider. Βάλε OPENROUTER_API_KEY, NVIDIA_API_KEY ή SECONDARY_FALLBACK_KEY στο .env.',
    );
  }
  throw new Error(`Απέτυχαν όλοι οι providers (${resolvedTask}). ${errors.join(' | ')}`);
}
