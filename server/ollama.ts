import { boardRequestedFor, buildChatSystemInstruction, type ChatMessage, type StudyMode } from './gemini';

export const OLLAMA_MODEL_ID = 'ollama:gemma3:4b';
const OLLAMA_MODEL_NAME = 'gemma3:4b';
export const OLLAMA_MODEL_IDS: Record<string, string> = {
  'ollama:gemma3:4b': 'gemma3:4b',
  'ollama:qwen/qwen3-4b-thinking-2507': 'qwen/qwen3-4b-thinking-2507',
};
const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, '');
const OLLAMA_REQUEST_TIMEOUT_MS = 120_000;
// The board system instruction is long, so the default 2048 context cuts it off.
const OLLAMA_NUM_CTX = Number(process.env.OLLAMA_NUM_CTX || 8192);
const OLLAMA_NUM_PREDICT = Number(process.env.OLLAMA_NUM_PREDICT || 2048);
const OLLAMA_KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || '30m';

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: string[];
}

interface OllamaResponse {
  model?: string;
  message?: { content?: unknown };
  error?: unknown;
}

function collectImageAttachments(message: ChatMessage) {
  const attachments = [...(message.attachments || [])];
  if (message.attachment && !attachments.some((item) => item.name === message.attachment?.name)) {
    attachments.push(message.attachment);
  }
  return attachments.filter((attachment) => attachment.mimeType.startsWith('image/') && attachment.dataBase64);
}

function normalizeMessages(messages: ChatMessage[]): OllamaMessage[] {
  const normalized: OllamaMessage[] = [];

  for (const message of messages) {
    if (!message || message.text?.startsWith('⚠️ [Σφάλμα') || message.text?.startsWith('[Σφάλμα')) continue;
    const text = message.text?.trim() || '';
    const images = collectImageAttachments(message).map((attachment) => attachment.dataBase64);
    if (!text && images.length === 0) continue;

    const role = message.role === 'user' ? 'user' : 'assistant';
    const content = text || 'Ανάλυσε τις εικόνες που επισυνάπτονται.';
    const previous = normalized[normalized.length - 1];
    if (previous?.role === role) {
      previous.content = [previous.content, content].filter(Boolean).join('\n\n');
      if (images.length > 0) previous.images = [...(previous.images || []), ...images];
    } else {
      normalized.push({ role, content, ...(images.length > 0 ? { images } : {}) });
    }
  }

  if (normalized[normalized.length - 1]?.role === 'assistant') normalized.pop();
  return normalized;
}

export async function executeOllamaTurn({
  messages,
  systemInstruction,
  model = OLLAMA_MODEL_ID,
  useSearchGrounding = false,
  mode = 'general',
}: {
  messages: ChatMessage[];
  systemInstruction?: string;
  model?: string;
  useSearchGrounding?: boolean;
  mode?: StudyMode;
}) {
  if (useSearchGrounding) {
    throw new Error('Η αναζήτηση Google δεν υποστηρίζεται από το τοπικό Ollama. Απενεργοποίησέ την ή επίλεξε μοντέλο Gemini.');
  }

  const contents = normalizeMessages(messages);
  if (contents.length === 0) throw new Error('Δεν υπάρχει έγκυρο μήνυμα χρήστη για αποστολή.');

  const requestMessages: OllamaMessage[] = [
    { role: 'system', content: buildChatSystemInstruction({ messages, systemInstruction, mode }) },
    ...contents,
  ];

  const requestedModel = model.startsWith('ollama:')
    ? model
    : OLLAMA_MODEL_ID;
  const ollamaModelName = OLLAMA_MODEL_IDS[requestedModel] || OLLAMA_MODEL_NAME;
  const boardRequested = boardRequestedFor(systemInstruction);

  let response: Response;
  try {
    response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: ollamaModelName,
        messages: requestMessages,
        stream: false,
        // Ollama grammar keeps the board answer valid JSON. Without it the small model writes prose.
        ...(boardRequested ? { format: 'json' } : {}),
        keep_alive: OLLAMA_KEEP_ALIVE,
        options: {
          temperature: boardRequested ? 0.4 : 0.7,
          num_ctx: OLLAMA_NUM_CTX,
          num_predict: OLLAMA_NUM_PREDICT,
        },
      }),
      signal: AbortSignal.timeout(OLLAMA_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error('Η σύνδεση με το Ollama ξεπέρασε το χρονικό όριο. Έλεγξε ότι εκτελείται στο http://localhost:11434 και δοκίμασε ξανά.');
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Δεν ήταν δυνατή η σύνδεση με το Ollama στο ${OLLAMA_BASE_URL}. Βεβαιώσου ότι εκτελείται και δοκίμασε ξανά. (${detail})`);
  }

  let responseBody: unknown;
  try {
    responseBody = await response.json();
  } catch {
    throw new Error(`Το Ollama επέστρεψε μη έγκυρη απάντηση (HTTP ${response.status}).`);
  }
  if (!responseBody || typeof responseBody !== 'object') {
    throw new Error(`Το Ollama επέστρεψε μη έγκυρη απάντηση (HTTP ${response.status}).`);
  }
  const data = responseBody as OllamaResponse;

  if (!response.ok) {
    const detail = typeof data.error === 'string' ? data.error : `HTTP ${response.status}`;
    if (response.status === 404 || /model .* not found/i.test(detail)) {
      throw new Error(`Το μοντέλο ${ollamaModelName} δεν βρέθηκε στο Ollama. Κατέβασέ το με: ollama pull ${ollamaModelName}`);
    }
    throw new Error(`Σφάλμα Ollama: ${detail}`);
  }

  const text = data.message?.content;
  if (typeof text !== 'string') {
    throw new Error('Το Ollama επέστρεψε απάντηση χωρίς έγκυρο κείμενο.');
  }
  if (!text.trim()) {
    throw new Error('Το Ollama επέστρεψε κενή απάντηση. Δοκίμασε ξανά.');
  }

  return {
    text: text.trim(),
    modelUsed: data.model || ollamaModelName,
    keySwitched: false,
  };
}
