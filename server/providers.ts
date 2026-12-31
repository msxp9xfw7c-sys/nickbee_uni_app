import crypto from 'crypto';
import { getEnv } from './env';
import { getProviderKey } from './provider-keys';
import { buildChatSystemInstruction, executeChatTurn, getGeminiConfig, type ChatMessage, type StudyMode } from './gemini';
import { extractQuizJsonText, extractWhiteboardJsonText } from './ollama';

// Timeout for one remote provider call. A hung provider must not block the next one.
const PROVIDER_TIMEOUT_MS = 45_000;
// HTTP statuses that must trigger the next provider (quota, missing model, bad gateway, busy, timeout).
const FAILOVER_STATUSES = new Set([401, 403, 404, 408, 429, 502, 503, 504]);

export type TaskType = 'vision' | 'reasoning' | 'quiz' | 'fast';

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
      quiz: readList('OPENROUTER_QUIZ_MODELS', [
        'nvidia/nemotron-3.5-lightning:free',
        'google/gemma-4-26b-a4b-it:free',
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

// 'auto' is an app-level choice, not a model id. Never send it to a provider.
function resolveModelName(value: string, fallback: string): string {
  const model = value.trim();
  if (!model || /^(auto|automatic|default)$/i.test(model)) return fallback;
  return model;
}

export function getSecondaryFallbackConfig(): { apiKey: string; model: string } {
  return {
    apiKey: readEnv('SECONDARY_FALLBACK_KEY') || getProviderKey('secondary'),
    model: resolveModelName(readEnv('SECONDARY_FALLBACK_MODEL', readEnv('GEMINI_MODEL')), 'gemini-3.5-flash-lite'),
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

const QUIZ_PATTERN = /(κουίζ|quiz|ερωτήσεις πολλαπλής|πολλαπλής επιλογής|τεστ|διαγώνισμα)/iu;
const REASONING_PATTERN = /(άσκηση|ασκηση|υποερώτημ|τράπεζα θεμάτων|τραπεζα θεματων|πανελλαδικ|απόδειξ|αποδειξ|απόδειξε|αποδειξε|λύσε|λυσε|εξίσωσ|εξισωσ|ολοκλήρωμ|παράγωγ|φυσική|φυσικη|χημεία|χημεια|μαθηματικ|βήμα[- ]βήμα|λύση|λυση)/iu;

/**
 * Chooses the task type for routing.
 * reasoning: the study board, math/physics and complex exercises -> heavy models.
 * quiz: quizzes -> light, calm models.
 * vision: a direct image request (the photo pipeline normally extracts text first).
 * fast: everything else and the quick buttons.
 */
export function classifyTaskType({ messages, mode = 'general' }: { messages: ChatMessage[]; mode?: StudyMode }): TaskType {
  if (mode === 'whiteboard' || mode === 'math_physics') return 'reasoning';
  if (mode === 'quiz') return 'quiz';
  if (mode === 'vision') return 'vision';
  if (mode === 'code') return 'reasoning';
  if (containsImage(messages)) return 'vision';
  const lastUserText = [...messages].reverse().find((message) => message.role === 'user')?.text || '';
  if (QUIZ_PATTERN.test(lastUserText)) return 'quiz';
  if (REASONING_PATTERN.test(lastUserText)) return 'reasoning';
  return 'fast';
}

interface VisionExtractionResult {
  text: string;
  provider: string;
  modelUsed: string;
  keySwitched: boolean;
  apiKeyFingerprint?: string;
  apiIndex?: number;
  groundingSources?: Array<{ title?: string; uri?: string }>;
}

const VISION_EXTRACTION_INSTRUCTION = `Είσαι ο αναγνώστης εικόνων του nickbee. Δούλεψε μόνο ως μάτι: διάβασε την εικόνα και μετέγραψέ την με ακρίβεια στα ελληνικά.
Κανόνες:
- Γράψε ΟΛΟ το κείμενο της εικόνας (εκφώνηση, δεδομένα, πίνακες, σχήματα, συντεταγμένες, μονάδες, αρίθμηση υποερωτημάτων) λέξη προς λέξη.
- Γράψε τύπους και μαθηματικά με LaTeX μέσα σε $...$ (π.χ. $\\frac{1}{2}$, $\\sqrt{x}$, $x^{2}$, $H_{2}O$).
- Περίγραψε σύντομα κάθε σχήμα, διάγραμμα ή γραφική παράσταση και τι δείχνει.
- ΜΗΝ λύνεις την άσκηση. ΜΗΝ προσθέτεις δικά σου δεδομένα. Αν κάτι δεν διακρίνεται, γράψε [δεν διακρίνεται].
- Χωρίς σχόλια ή προλόγους. Μόνο τα δεδομένα της εικόνας.`;

/** Stage 1 of the photo pipeline: a vision model reads the image and returns clean text data. */
async function extractImageData({
  messages,
  model,
  apiIndex,
  apiKeyId,
  beforeGemini,
}: {
  messages: ChatMessage[];
  model: string;
  apiIndex?: number;
  apiKeyId?: string | null;
  beforeGemini?: () => void;
}): Promise<VisionExtractionResult> {
  const errors: string[] = [];

  const openrouter = getOpenRouterConfig();
  if (openrouter.apiKey) {
    for (const candidateModel of openrouter.models.vision) {
      try {
        const result = await runOpenAICompatible({
          config: {
            name: 'OpenRouter',
            baseUrl: openrouter.baseUrl,
            apiKey: openrouter.apiKey,
            model: candidateModel,
            supportsVision: true,
          },
          messages,
          systemInstruction: VISION_EXTRACTION_INSTRUCTION,
          mode: 'vision',
        });
        return {
          text: result.text,
          provider: 'OpenRouter',
          modelUsed: result.modelUsed,
          keySwitched: false,
          apiKeyFingerprint: keyFingerprint(openrouter.apiKey),
        };
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  if (getGeminiConfig().configured) {
    try {
      beforeGemini?.();
      const result = await executeChatTurn({
        messages,
        systemInstruction: VISION_EXTRACTION_INSTRUCTION,
        model,
        useSearchGrounding: false,
        apiIndex,
        apiKeyId,
        mode: 'vision',
      });
      return {
        text: result.text,
        provider: 'Google Gemini',
        modelUsed: result.modelUsed,
        keySwitched: result.keySwitched,
        apiKeyFingerprint: result.apiKeyFingerprint,
        apiIndex: result.apiIndex,
        groundingSources: result.groundingSources,
      };
    } catch (error) {
      errors.push(`Gemini: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const secondary = getSecondaryFallbackConfig();
  if (secondary.apiKey) {
    try {
      const text = await runGeminiWithKey({
        apiKey: secondary.apiKey,
        model: secondary.model,
        messages,
        systemInstruction: VISION_EXTRACTION_INSTRUCTION,
        mode: 'vision',
      });
      return {
        text,
        provider: 'SECONDARY_FALLBACK',
        modelUsed: `secondary:${secondary.model}`,
        keySwitched: false,
        apiKeyFingerprint: keyFingerprint(secondary.apiKey),
      };
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  throw new ProviderError(
    `Δεν βρέθηκε μοντέλο που να διαβάζει εικόνες. ${errors.join(' | ')}`.trim(),
    false,
  );
}

/** Removes the image from the messages and adds the extracted text instead. */
function replaceImagesWithExtractedText(messages: ChatMessage[], extractedText: string): ChatMessage[] {
  return messages.map((message) => {
    if (!message) return message;
    const attachments = [
      ...(message.attachments || []),
      ...(message.attachment ? [message.attachment] : []),
    ];
    const hasImage = attachments.some((item) => item.mimeType.startsWith('image/') && item.dataBase64);
    if (!hasImage) return message;
    const clean: ChatMessage = { ...message };
    delete clean.attachment;
    if (clean.attachments) {
      const rest = clean.attachments.filter((item) => !item.mimeType.startsWith('image/'));
      if (rest.length > 0) clean.attachments = rest;
      else delete clean.attachments;
    }
    const ownText = message.text?.trim() || '';
    const extracted = extractedText.trim();
    if (extracted && !ownText.includes(extracted)) {
      clean.text = `${ownText}\n\n[Δεδομένα από τη φωτογραφία]:\n${extracted}`.trim();
    }
    return clean;
  });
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
        max_tokens: mode === 'whiteboard' || mode === 'quiz' ? 2600 : 900,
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
  // Photo pipeline: the vision model reads the image first, then the chosen model works on the text.
  let routedMessages = messages;
  if (containsImage(messages)) {
    try {
      const extraction = await extractImageData({ messages, model: parsed.model, apiIndex, apiKeyId, beforeGemini });
      routedMessages = replaceImagesWithExtractedText(messages, extraction.text);
    } catch (error) {
      // The chosen model can still read the image itself if it supports vision.
      if (parsed.provider === 'nvidia') throw error;
    }
  }
  const routedHasImages = containsImage(routedMessages);
  const resolvedTask: TaskType = classifyTaskType({ messages: routedMessages, mode });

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
        messages: routedMessages,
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
      if (routedHasImages) {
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
        messages: routedMessages,
        systemInstruction,
        mode,
        disableThinking: resolvedTask === 'fast' || resolvedTask === 'quiz',
      });
      return finish({ ...result, apiKeyFingerprint: keyFingerprint(key) });
    }

    if (parsed.provider === 'gemini') {
      if (!getGeminiConfig().configured) {
        throw new ProviderError('Το Google Gemini δεν έχει κλειδί. Βάλε GEMINI_API_KEY στο .env.', false);
      }
      beforeGemini?.();
      const result = await executeChatTurn({
        messages: routedMessages,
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
      messages: routedMessages,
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
  const errors: string[] = [];
  let attempted = 0;

  // Stage 1 (photo pipeline): a vision model reads the image and returns text data.
  // Stage 2: a text model works on that data: heavy model for the board/math, light model for quiz/chat.
  let routedMessages = messages;
  if (containsImage(messages)) {
    const extraction = await extractImageData({ messages, model, apiIndex, apiKeyId, beforeGemini });
    routedMessages = replaceImagesWithExtractedText(messages, extraction.text);
  }

  const resolvedTask: TaskType = taskType || classifyTaskType({ messages: routedMessages, mode });
  const hasImages = containsImage(routedMessages);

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
          messages: routedMessages,
          systemInstruction,
          mode,
          disableThinking: resolvedTask === 'fast' || resolvedTask === 'quiz',
        });
        return finish({ ...result, apiKeyFingerprint: keyFingerprint(openrouter.apiKey) });
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  // 2. NVIDIA Build: text only. Never for images.
  // reasoning: NVIDIA_API_KEY + NVIDIA_REASONING_MODEL (heavy). quiz/fast: NVIDIA_FAST_API_KEY + NVIDIA_FAST_MODEL (light).
  const nvidia = getNvidiaConfig();
  if (resolvedTask !== 'vision') {
    const heavyTask = resolvedTask === 'reasoning';
    const nvidiaModel = heavyTask
      ? resolveModelName(nvidia.reasoningModel, 'nvidia/nemotron-3-ultra-550b-a55b')
      : resolveModelName(nvidia.fastModel, 'nvidia/nemotron-3.5-lightning-30b-a3b');
    const nvidiaKey = heavyTask ? nvidia.apiKey : nvidia.fastApiKey;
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
          messages: routedMessages,
          systemInstruction,
          mode,
          disableThinking: resolvedTask === 'fast' || resolvedTask === 'quiz',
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
        messages: routedMessages,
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
        messages: routedMessages,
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
