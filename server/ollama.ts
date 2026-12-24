import { buildChatSystemInstruction, type ChatMessage, type StudyMode } from './gemini';

export const OLLAMA_MODEL_ID = 'ollama:gemma3:4b';
const OLLAMA_MODEL_NAME = 'gemma3:4b';
export const OLLAMA_MODEL_IDS: Record<string, string> = {
  'ollama:gemma3:4b': 'gemma3:4b',
  'ollama:qwen/qwen3-4b-thinking-2507': 'qwen/qwen3-4b-thinking-2507',
};
const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, '');
const OLLAMA_REQUEST_TIMEOUT_MS = 120_000;
const QUIZ_RETRY_PROMPT = 'Επέστρεψε αποκλειστικά ένα JSON αντικείμενο κουίζ με πεδία title, courseName, difficulty και questions. Κάθε question πρέπει να έχει id, question, ακριβώς 4 options, numeric correctIndex από 0 έως 3 και explanation.';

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

function extractQuizJsonText(text: string): string | null {
  const trimmed = text.trim();
  const candidates = [
    ...[...trimmed.matchAll(/```(?:quiz|json)?[ \t]*\r?\n?([\s\S]*?)```/gi)].map((match) => match[1]),
  ];
  for (let start = trimmed.indexOf('{'); start >= 0; start = trimmed.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < trimmed.length; index += 1) {
      const character = trimmed[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
      } else if (character === '"') {
        inString = true;
      } else if (character === '{') {
        depth += 1;
      } else if (character === '}') {
        depth -= 1;
        if (depth === 0) {
          candidates.push(trimmed.slice(start, index + 1));
          break;
        }
      }
    }
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as {
        title?: unknown;
        courseName?: unknown;
        difficulty?: unknown;
        questions?: Array<{
          question?: unknown;
          options?: unknown[];
          correctIndex?: unknown;
          numericCorrectIndex?: unknown;
          explanation?: unknown;
          topic?: unknown;
        }>;
      };
      if (parsed && Array.isArray(parsed.questions) && parsed.questions.length >= 2) {
        const normalizedQuestions = parsed.questions.map((question, index) => {
          const rawIndex = typeof question.correctIndex === 'number'
            ? question.correctIndex
            : typeof question.numericCorrectIndex === 'number'
              ? question.numericCorrectIndex
              : -1;
          return {
            id: index + 1,
            question: typeof question.question === 'string' ? question.question.trim() : '',
            options: Array.isArray(question.options)
              ? question.options.slice(0, 4).map((option) => String(option).trim())
              : [],
            correctIndex: rawIndex,
            explanation: typeof question.explanation === 'string'
              ? question.explanation.trim()
              : 'Δεν δόθηκε αναλυτική επεξήγηση.',
            topic: typeof question.topic === 'string' ? question.topic : typeof parsed.courseName === 'string' ? parsed.courseName : 'Γενική Ύλη',
          };
        });
        if (normalizedQuestions.every((question) =>
          question.question &&
          question.options.length === 4 &&
          question.correctIndex >= 0 &&
          question.correctIndex < 4
        )) {
          return JSON.stringify({
            title: typeof parsed.title === 'string' ? parsed.title : 'Διαδραστικό Ακαδημαϊκό Κουίζ',
            courseName: typeof parsed.courseName === 'string' ? parsed.courseName : 'Ακαδημαϊκή ύλη',
            difficulty: 'medium',
            questions: normalizedQuestions,
          });
        }
      }
    } catch {
      // Try the next JSON candidate.
    }
  }
  return null;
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

  const callOllama = async (messagesForCall: OllamaMessage[]): Promise<Response> => {
    try {
      return await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: ollamaModelName,
          messages: messagesForCall,
          stream: false,
          ...(mode === 'quiz' ? { format: 'json' } : {}),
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
  };

  let response = await callOllama(requestMessages);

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

  if (mode === 'quiz') {
    const quizJson = extractQuizJsonText(text);
    if (!quizJson) {
      const retryMessages: OllamaMessage[] = [
        ...requestMessages,
        { role: 'assistant', content: text },
        { role: 'user', content: QUIZ_RETRY_PROMPT },
      ];
      const retryResponse = await callOllama(retryMessages);
      let retryBody: unknown;
      try {
        retryBody = await retryResponse.json();
      } catch {
        throw new Error('Το Ollama δεν επέστρεψε έγκυρο JSON κουίζ.');
      }
      const retryData = retryBody as OllamaResponse;
      const retryText = retryData.message?.content;
      if (typeof retryText !== 'string') {
        throw new Error('Το Ollama δεν επέστρεψε έγκυρο JSON κουίζ.');
      }
      const retryQuizJson = extractQuizJsonText(retryText);
      if (!retryQuizJson) {
        throw new Error('Το κουίζ δεν ήταν δυνατό να διαμορφωθεί. Δοκίμασε ξανά με το κουμπί Κουίζ.');
      }
      return {
        text: `\`\`\`quiz\n${retryQuizJson}\n\`\`\``,
        modelUsed: retryData.model || ollamaModelName,
        keySwitched: false,
      };
    }
    return {
      text: `\`\`\`quiz\n${quizJson}\n\`\`\``,
      modelUsed: data.model || ollamaModelName,
      keySwitched: false,
    };
  }

  return {
    text: text.trim(),
    modelUsed: data.model || ollamaModelName,
    keySwitched: false,
  };
}
