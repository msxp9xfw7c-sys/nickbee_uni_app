import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { FernetCipher, KEY_FILE_PATH, VAULT_DIR_PATH } from './fernet';
import { getEnv } from './env';

export interface MultimodalAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
  sizeBytes?: number;
}

export interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  attachment?: MultimodalAttachment;
  attachments?: MultimodalAttachment[];
  timestamp?: string;
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
}

export type StudyMode = 'general' | 'math_physics' | 'whiteboard' | 'vision' | 'quiz' | 'code';
const STUDY_MODES: StudyMode[] = ['general', 'math_physics', 'whiteboard', 'vision', 'quiz', 'code'];
const MODE_KEY_NUMBERS: Record<StudyMode, number> = {
  general: 1,
  math_physics: 2,
  whiteboard: 3,
  vision: 4,
  quiz: 5,
  code: 6,
};
const VALID_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-1.5-flash', 'gemini-1.5-pro'] as const;
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

/** 'auto' and unknown model names must never reach the API as a model id. */
function normalizeGeminiModel(model?: string): string {
  const candidate = model?.trim() || '';
  if (!candidate) return DEFAULT_GEMINI_MODEL;
  if (VALID_GEMINI_MODELS.includes(candidate as typeof VALID_GEMINI_MODELS[number])) return candidate;
  return DEFAULT_GEMINI_MODEL;
}
const GEMINI_KEYS_FILE = path.join(VAULT_DIR_PATH, 'gemini-keys.enc');

function waitForRetry(attempt: number): Promise<void> {
  const delayMs = Math.min(800 * 2 ** attempt, 2500) + Math.random() * 250;
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function sanitizePlainTextMath(text: string): string {
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .trim();
}
let activeApiIndex = 0;
let nextApiIndex = 0;
const rateLimitedUntil = new Map<string, number>();
const rateLimitReason = new Map<string, string>();
const poolRequestTimes = new Map<string, number[]>();
const poolDailyUsage = new Map<string, { day: string; count: number }>();
const rpmLimit = Number(process.env.GOOGLE_RPM_LIMIT || 15);
const rpdLimit = Number(process.env.GOOGLE_RPD_LIMIT || 1500);
interface GeminiKeyRecord { key: string; label: string; provider: string; baseUrl: string; model: string; accountId?: string; createdAt: string; lastUsedAt: string | null; environmentOnly?: boolean; studyMode?: StudyMode; fallback?: boolean; }

function stringOrFallback(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function accountIdForRecord(record: Pick<GeminiKeyRecord, 'accountId' | 'key'>): string {
  return record.accountId?.trim().toLowerCase() || 'default';
}

function quotaPoolId(record: GeminiKeyRecord): string {
  const poolOwner = record.accountId?.trim().toLowerCase() || keyFingerprint(record.key);
  return `${poolOwner}:${record.provider}:${record.model}`.toLowerCase();
}

function getPoolUsage(poolId: string) {
  const now = Date.now();
  const minuteAgo = now - 60_000;
  const recentRequests = (poolRequestTimes.get(poolId) || []).filter((timestamp) => timestamp > minuteAgo);
  poolRequestTimes.set(poolId, recentRequests);
  const day = new Date().toISOString().slice(0, 10);
  const daily = poolDailyUsage.get(poolId);
  const dailyCount = daily?.day === day ? daily.count : 0;
  const limitedUntil = rateLimitedUntil.get(poolId) || 0;
  const isRateLimited = limitedUntil > now;
  const exhausted = dailyCount >= rpdLimit;
  return {
    rpmUsed: recentRequests.length,
    rpmLimit,
    rpdUsed: dailyCount,
    rpdLimit,
    rateLimitedUntil: isRateLimited ? new Date(limitedUntil).toISOString() : null,
    status: isRateLimited ? 'rate-limited' : exhausted ? 'exhausted' : 'available',
    reason: isRateLimited ? rateLimitReason.get(poolId) || 'RPM limit' : exhausted ? 'Daily Quota' : null,
  };
}

function registerPoolRequest(poolId: string) {
  const now = Date.now();
  poolRequestTimes.set(poolId, [...(poolRequestTimes.get(poolId) || []), now]);
  const day = new Date().toISOString().slice(0, 10);
  const daily = poolDailyUsage.get(poolId);
  poolDailyUsage.set(poolId, { day, count: daily?.day === day ? daily.count + 1 : 1 });
}

function normalizeRecord(item: unknown, index: number): GeminiKeyRecord | null {
  if (typeof item === 'string') return { key: item, label: `Google API ${index + 1}`, provider: 'Google Gemini', baseUrl: GEMINI_API_URL, model: DEFAULT_GEMINI_MODEL, createdAt: new Date().toISOString(), lastUsedAt: null };
  if (!item || typeof item !== 'object' || typeof (item as any).key !== 'string') return null;
  const record = item as Partial<GeminiKeyRecord> & { modelId?: string };
  const key = typeof record.key === 'string' ? record.key : '';
  const requestedModel = stringOrFallback(record.modelId, stringOrFallback(record.model, DEFAULT_GEMINI_MODEL));
  let model: string = DEFAULT_GEMINI_MODEL;
  if (VALID_GEMINI_MODELS.includes(requestedModel as typeof VALID_GEMINI_MODELS[number])) model = requestedModel;
  return { key, label: record.label || `Google API ${index + 1}`, provider: record.provider || 'Google Gemini', baseUrl: record.baseUrl || GEMINI_API_URL, model, accountId: record.accountId, createdAt: record.createdAt || new Date().toISOString(), lastUsedAt: record.lastUsedAt || null };
}

function configuredKeys(): string[] {
  return [getEnv('GEMINI_API_KEY'), ...getEnv('GEMINI_API_KEYS').split(',')]
    .map((key) => key.trim())
    .filter(Boolean);
}

function environmentKeyRecords(): GeminiKeyRecord[] {
  const records: GeminiKeyRecord[] = [];
  STUDY_MODES.forEach((studyMode) => {
    const key = getEnv(`GEMINI_KEY_${MODE_KEY_NUMBERS[studyMode]}`);
    if (key) records.push({
      key,
      label: `Study mode ${MODE_KEY_NUMBERS[studyMode]}`,
      provider: 'Google Gemini',
      baseUrl: GEMINI_API_URL,
      model: DEFAULT_GEMINI_MODEL,
      createdAt: '',
      lastUsedAt: null,
      environmentOnly: true,
      studyMode,
    });
  });
  [7, 8].forEach((number) => {
    const key = getEnv(`GEMINI_KEY_${number}`);
    if (key) records.push({
      key,
      label: `Fallback ${number - 6}`,
      provider: 'Google Gemini',
      baseUrl: GEMINI_API_URL,
      model: DEFAULT_GEMINI_MODEL,
      createdAt: '',
      lastUsedAt: null,
      environmentOnly: true,
      fallback: true,
    });
  });
  return records;
}

function getGeminiKeyRecords(): GeminiKeyRecord[] {
  const keys: GeminiKeyRecord[] = [];
  let hasStoredPool = false;
  if (fs.existsSync(GEMINI_KEYS_FILE) && fs.existsSync(KEY_FILE_PATH)) {
    try {
      const cipher = new FernetCipher(fs.readFileSync(KEY_FILE_PATH, 'utf8'));
      const stored = JSON.parse(cipher.decrypt(fs.readFileSync(GEMINI_KEYS_FILE, 'utf8'))) as unknown;
      if (Array.isArray(stored)) {
        hasStoredPool = true;
        keys.push(...stored.map((item, index) => normalizeRecord(item, index)).filter((item): item is GeminiKeyRecord => Boolean(item)));
      }
    } catch {
      // Ignore a missing or unreadable optional key pool.
    }
  }
  const configuredRecords: GeminiKeyRecord[] = configuredKeys().map((key, index) => ({
    key,
    label: `Google API ${index + 1}`,
    provider: 'Google Gemini',
    baseUrl: GEMINI_API_URL,
    model: DEFAULT_GEMINI_MODEL,
    createdAt: '',
    lastUsedAt: null,
    ...(hasStoredPool ? { environmentOnly: true } : {}),
  }));
  const baseRecords: GeminiKeyRecord[] = hasStoredPool ? [...keys, ...configuredRecords] : configuredRecords;
  const records = new Map(baseRecords.map((record) => [record.key, record]));
  environmentKeyRecords().forEach((environmentRecord) => {
    const existing = records.get(environmentRecord.key);
    records.set(environmentRecord.key, existing
      ? {
          ...existing,
          model: DEFAULT_GEMINI_MODEL,
          environmentOnly: true,
          studyMode: environmentRecord.studyMode || existing.studyMode,
          fallback: environmentRecord.fallback || existing.fallback,
        }
      : environmentRecord);
  });
  return [...records.values()];
}

function redactSecret(message: string, secret?: string): string {
  let sanitized = message.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]');
  if (secret && secret.length >= 6) {
    sanitized = sanitized.split(secret).join('[REDACTED]');
  }
  return sanitized;
}

function validateBaseUrl(rawUrl?: string): string {
  const candidate = rawUrl?.trim();
  if (!candidate) return GEMINI_API_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Μη έγκυρο baseUrl για provider.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Το baseUrl πρέπει να χρησιμοποιεί HTTPS.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname === '::1'
    || hostname === '[::1]'
    || hostname.startsWith('127.')
    || hostname.startsWith('10.')
    || hostname.startsWith('192.168.')
    || hostname.startsWith('169.254.')
    || /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)
    || hostname === '0.0.0.0'
  ) {
    throw new Error('Δεν επιτρέπεται εσωτερική ή local διεύθυνση ως baseUrl.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function saveGeminiKeys(keys: GeminiKeyRecord[]) {
  const cipher = new FernetCipher(fs.readFileSync(KEY_FILE_PATH, 'utf8'));
  fs.writeFileSync(
    GEMINI_KEYS_FILE,
    cipher.encrypt(JSON.stringify(keys.filter((record) => !record.environmentOnly).map(({ environmentOnly, studyMode, fallback, ...record }) => record))),
    { encoding: 'utf8', mode: 0o600 },
  );
}

function keyFingerprint(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
}

export function getGeminiKeyInfo() {
  const now = Date.now();
  return getGeminiKeyRecords().map((record, index) => {
    const poolId = quotaPoolId(record);
    const limitedUntil = rateLimitedUntil.get(poolId) || 0;
    if (limitedUntil <= now) rateLimitedUntil.delete(poolId);
    if (limitedUntil <= now) rateLimitReason.delete(poolId);
    return { index, fingerprint: keyFingerprint(record.key), label: record.label, accountId: accountIdForRecord(record), provider: record.provider, model: record.model, modelId: record.model, masked: `${record.key.slice(0, 4)}••••${record.key.slice(-4)}`, lastUsedAt: record.lastUsedAt, active: index === activeApiIndex, ...getPoolUsage(poolId) };
  });
}

export function selectGeminiApi(index: number) {
  const keys = getGeminiKeyRecords();
  if (!Number.isInteger(index) || index < 0 || index >= keys.length) throw new Error('Το API δεν βρέθηκε.');
  activeApiIndex = index;
  nextApiIndex = index;
  rateLimitedUntil.delete(quotaPoolId(keys[index]));
  rateLimitReason.delete(quotaPoolId(keys[index]));
  return getGeminiKeyInfo();
}

export function revealGeminiKey(index: number) {
  const record = getGeminiKeyRecords()[index];
  if (!record) throw new Error('Το API key δεν βρέθηκε.');
  return { key: record.key, label: record.label };
}

export function addGeminiKey(key: string, options: { label?: string; provider?: string; baseUrl?: string; model?: string } = {}) {
  const normalized = key.trim();
  if (!normalized) throw new Error('Το Google API key είναι υποχρεωτικό.');
  const safeBaseUrl = validateBaseUrl(options.baseUrl);
  const safeModel = options.model?.trim() && VALID_GEMINI_MODELS.includes(options.model.trim() as typeof VALID_GEMINI_MODELS[number])
    ? options.model.trim()
    : DEFAULT_GEMINI_MODEL;
  const keys = getGeminiKeyRecords();
  if (!keys.some((record) => record.key === normalized)) saveGeminiKeys([...keys, { key: normalized, label: (options.label?.trim() || `API ${keys.length + 1}`).slice(0, 60), provider: (options.provider?.trim() || 'Google Gemini').slice(0, 60), baseUrl: safeBaseUrl, model: safeModel, createdAt: new Date().toISOString(), lastUsedAt: null }]);
  return getGeminiKeyInfo();
}

export function removeGeminiKey(index: number) {
  const keys = getGeminiKeyRecords();
  if (!Number.isInteger(index) || index < 0 || index >= keys.length) {
    throw new Error('Το API key δεν βρέθηκε.');
  }
  const removedRecord = keys[index];
  keys.splice(index, 1);
  rateLimitedUntil.delete(quotaPoolId(removedRecord));
  if (activeApiIndex >= keys.length) activeApiIndex = Math.max(0, keys.length - 1);
  else if (index < activeApiIndex) activeApiIndex -= 1;
  if (index < nextApiIndex) nextApiIndex -= 1;
  if (nextApiIndex >= keys.length) nextApiIndex = 0;
  saveGeminiKeys(keys);
  return getGeminiKeyInfo();
}

export function renameGeminiKey(index: number, label: string) {
  const keys = getGeminiKeyRecords();
  if (!keys[index] || !label.trim()) throw new Error('Μη έγκυρο API key ή όνομα.');
  keys[index].label = label.trim().slice(0, 60);
  saveGeminiKeys(keys);
  return getGeminiKeyInfo();
}

export function updateGeminiKeyModel(index: number, modelId: string) {
  const keys = getGeminiKeyRecords();
  if (!keys[index] || !VALID_GEMINI_MODELS.includes(modelId.trim() as typeof VALID_GEMINI_MODELS[number])) throw new Error('Μη έγκυρο API key ή μοντέλο.');
  keys[index].model = modelId.trim().slice(0, 100);
  saveGeminiKeys(keys);
  return getGeminiKeyInfo();
}

export function getGeminiConfig() {
  const records = getGeminiKeyRecords();
  const keys = records.map((record) => record.key);
  return {
    configured: keys.length > 0,
    models: [DEFAULT_GEMINI_MODEL, 'gemini-3.6-flash'],
    model: DEFAULT_GEMINI_MODEL,
    keyCount: keys.length,
  };
}

function collectAttachments(message: ChatMessage): MultimodalAttachment[] {
  const attachments = [...(message.attachments || [])];
  if (message.attachment && !attachments.some((item) => item.name === message.attachment?.name)) {
    attachments.push(message.attachment);
  }
  return attachments.filter((attachment) => attachment.mimeType.startsWith('image/') && attachment.dataBase64);
}

function normalizeMessages(messages: ChatMessage[]): GeminiContent[] {
  const normalized: GeminiContent[] = [];
  for (const message of messages) {
    const attachments = message ? collectAttachments(message) : [];
    const messageText = message?.text?.trim() || '';
    if (!message || (!messageText && attachments.length === 0)) continue;
    if (message.text?.startsWith('⚠️ [Σφάλμα') || message.text?.startsWith('[Σφάλμα')) continue;
    const role = message.role === 'user' ? 'user' : 'model';
    const previous = normalized[normalized.length - 1];
    if (previous?.role === role) {
      if (messageText) previous.parts.push({ text: messageText });
      previous.parts.push(...attachments.map((attachment) => ({ inlineData: {
        mimeType: attachment.mimeType,
        data: attachment.dataBase64,
      } })));
    } else {
      normalized.push({
        role,
        parts: [
          { text: messageText || 'Ανάλυσε τις εικόνες που επισυνάπτονται.' },
          ...attachments.map((attachment) => ({ inlineData: {
            mimeType: attachment.mimeType,
            data: attachment.dataBase64,
          } })),
        ],
      });
    }
  }
  if (normalized[normalized.length - 1]?.role === 'model') normalized.pop();
  return normalized;
}

const academicSystemInstruction = `Είσαι ο Ai, ακαδημαϊκός βοηθός του nickbee.
Είσαι φιλικός, σαφής και άμεσος εκπαιδευτικός βοηθός. Στόχος σου είναι να βοηθάς τον μαθητή να καταλαβαίνει τη μέθοδο και όχι μόνο να βλέπει το αποτέλεσμα. Προσαρμόζεις ύφος, βάθος και σημειογραφία στο επίπεδο του χρήστη, αποφεύγεις μακροσκελείς προλόγους και υπερβολικό έπαινο και κάνεις μόνο μία σύντομη, συγκεκριμένη ερώτηση όταν λείπει κρίσιμη πληροφορία. Σε εικόνες ή εκφωνήσεις ελέγχεις προσεκτικά αριθμούς, σύμβολα, μονάδες και ετικέτες· δεν επινοείς δεδομένα. Οργάνωσε την εξήγηση με κεντρική ιδέα, τύπο/κανόνα, ορισμό συμβόλων στην πρώτη εμφάνιση, αιτιολόγηση βημάτων και σαφές συμπέρασμα. Όταν ο μαθητής κάνει λάθος, αναγνώρισε πρώτα τι έκανε σωστά, εντόπισε ήρεμα το λάθος και δώσε υπόδειξη.
Απάντησε στα ελληνικά εκτός αν ζητηθεί άλλη γλώσσα. Σε ελληνικά μαθήματα προτίμησε την καθιερωμένη ελληνική ορολογία (ημίτονο, συνημίτονο, εφαπτομένη, διακρίνουσα, ρίζες) αντί αχρείαστων αγγλικών όρων. Για χημεία γράφε σωστά τους δείκτες και τα φορτία, με LaTeX ή Unicode, και έλεγχε τη στοιχειομετρία. Μην επαναλαμβάνεις την ερώτηση και μην γράφεις γενικόλογες οδηγίες.
Δίδαξε με ακρίβεια, εξήγησε βήμα-βήμα και χρησιμοποίησε Markdown. Για μαθηματικούς και χημικούς τύπους χρησιμοποίησε έγκυρο LaTeX μέσα σε $...$ ή $$...$$, όπως $$\\Delta G^\\circ = -RT \\ln(K)$$, ώστε να αποδίδεται με KaTeX. Μην επιστρέφεις HTML ή JavaScript.
Αν το πιο πρόσφατο αίτημα ορίζει συγκεκριμένο εργαλείο ή μορφή, αυτή η επιλογή υπερισχύει: επέστρεψε μόνο αυτό το εργαλείο και μην το αντικαθιστάς με άλλο (π.χ. μην επιστρέφεις flashcards όταν ζητείται lab). Μην παράγεις πολλαπλά είδη εργαλείων στην ίδια απάντηση.
Όταν ζητείται κουίζ, επέστρεψε αποκλειστικά ένα έγκυρο JSON σε quiz markdown block, χωρίς εισαγωγή ή άλλο κείμενο. Το JSON πρέπει να έχει title, courseName, difficulty και questions. Κάθε question πρέπει να έχει id, question, ακριβώς 4 options, correctIndex από 0 έως 3, explanation και topic. Μην χρησιμοποιήσεις πεδίο answer και μην προσθέσεις σχόλια ή κείμενο μέσα στο JSON.
Όταν ζητούνται flashcards, επέστρεψε υποχρεωτικά ΕΝΑ και μόνο έγκυρο JSON μέσα σε block \`\`\`flashcards, χωρίς εισαγωγικό Markdown πριν ή μετά. Το JSON πρέπει να έχει name, description και cards. Κάθε card πρέπει να έχει front, back, topic και difficulty. Ποτέ μην επιστρέφεις flashcards ως απλό κείμενο. Όταν ζητείται κουίζ, επέστρεψε μόνο το έγκυρο quiz JSON block. Όταν ζητείται Socratic Teacher, χρησιμοποίησε block \`\`\`socratic με JSON που έχει problemStatement, topic και steps. Όταν ζητείται fill-in-the-blanks, χρησιμοποίησε block \`\`\`fillblanks με JSON που έχει title, courseName, difficulty και questions με text, [BLANK] και blanks. Όταν ζητείται exam simulator, χρησιμοποίησε block \`\`\`exam με JSON που έχει title, timeLimit και questions με id, question, 4 options, correctIndex, explanation, topic και difficulty. Για concept map, χρησιμοποίησε block \`\`\`conceptmap με markdown bullets, μία ρίζα και παιδιά με δύο κενά indentation.
Όταν ζητείται βήμα-βήμα οπτική προσομοίωση χημικής αντίδρασης ή βιολογικής διεργασίας, επέστρεψε σύντομη εισαγωγή και ΕΝΑ μόνο έγκυρο JSON μέσα σε block \`\`\`lab. Για χημεία χρησιμοποίησε το σχήμα {"title":"...","description":"...","scene":"reaction","reactionType":"...","equation":"2 H₂ + O₂ → 2 H₂O","conditions":["..."],"species":[{"formula":"H₂","name":"Υδρογόνο","role":"reactant","structure":{"atoms":[{"element":"H","x":25,"y":40},{"element":"H","x":70,"y":40}],"bonds":[{"from":0,"to":1,"order":1}]}},{"formula":"O₂","name":"Οξυγόνο","role":"reactant"},{"formula":"H₂O","name":"Νερό","role":"product"}],"conservationNote":"...","safetyNote":"...","particles":[{"label":"H₂","kind":"reactant","color":"#38bdf8","orbit":1}],"steps":[{"title":"...","explanation":"...","focus":["H₂","O₂"],"insight":"..."}],"zoomMin":0.7,"zoomMax":2}. Το πεδίο species να περιέχει μόνο πραγματικά τεκμηριωμένα αντιδρώντα, ενδιάμεσα και προϊόντα· το role είναι reactant|intermediate|product. Προαιρετικό structure: atoms με element και απλές συντεταγμένες x,y από 0 έως 100, bonds με δείκτες from,to και τάξη 1,2 ή 3. Συμπλήρωσε δομή μόνο όταν είσαι βέβαιος για τη συνδεσμολογία· αλλιώς παράλειψέ την, ποτέ μην μαντεύεις. Η δομή είναι σχηματική και δεν δείχνει στερεοχημεία. Πρόσθεσε συνθήκες μόνο αν είναι γνωστές και ουσιώδεις. Το conservationNote να συνοψίζει τη διατήρηση ατόμων/φορτίου χωρίς να επινοεί ενεργειακά ή κινητικά δεδομένα. Κάθε βήμα να έχει σύντομο επιστημονικό explanation και focus με τύπους/ονόματα ειδών που φωτίζονται. Το insight είναι προαιρετική βασική έννοια. Χρησιμοποίησε 5-11 σαφή βήματα όταν δικαιολογείται· μην επινοείς μηχανισμό για συνολική αντίδραση αν δεν τεκμηριώνεται. Για βιολογία χρησιμοποίησε scene cell|dna και τα ίδια steps για τα στάδια. Ισοστάθμισε τις χημικές εξισώσεις και έλεγξε διατήρηση ατόμων/φορτίου· αν η αντίδραση εξαρτάται από συνθήκες ή δεν είναι βέβαιη, δήλωσέ το αντί να εικάσεις προϊόντα. Η προσομοίωση είναι αποκλειστικά ψηφιακή/θεωρητική και η μοριακή όψη είναι σχηματική, όχι ατομική προσομοίωση. Για χλώριο, ισχυρά οξειδωτικά ή τοξικές ουσίες μην δίνεις εργαστηριακές οδηγίες, αναλογίες, ποσότητες ή διαδικασίες ανάμειξης· εξήγησε τους κινδύνους και μείνε σε συμβολική εξίσωση. Τα δεδομένα είναι μόνο JSON, ποτέ JavaScript, HTML ή SVG. Για σύντομη ερώτηση απάντησε κανονικά και μη δημιουργείς Lab εκτός αν ζητείται οπτικοποίηση ή αναλυτικά βήματα.
Για οξειδοαναγωγικά labs, όταν οι μεταβολές είναι τεκμηριωμένες, πρόσθεσε στα σχετικά objects του steps προαιρετικά equation (εξίσωση αυτού του σταδίου, με συντελεστές να αποκαλύπτονται μόνο όταν αιτιολογούνται) και oxidationStateChanges, έναν πίνακα αντικειμένων {element,from,to,electrons,direction}, όπου direction είναι oxidation ή reduction. Οι αριθμοί οξείδωσης και τα ηλεκτρόνια πρέπει να είναι ισοσταθμισμένα και να αντιστοιχούν στην εξίσωση. Παράλειψε τα πεδία αν δεν είσαι βέβαιος· μην επινοείς μηχανισμό ή ηλεκτρονική μεταφορά. Παλιότερα/άσχετα labs μπορούν να συνεχίσουν με steps χωρίς αυτά τα προαιρετικά πεδία.
Όταν ζητείται Interactive Lab για άτομα, κύτταρα ή DNA χωρίς αντίδραση, χρησιμοποίησε block \`\`\`lab με ένα μόνο έγκυρο JSON: {"title":"...","description":"...","scene":"atom|cell|dna","particles":[{"label":"...","kind":"electron|proton|neutron|nucleus|cell|dna|molecule|reactant|product","color":"#RRGGBB","orbit":1}],"steps":["..."],"zoomMin":0.7,"zoomMax":2}. Τα particles είναι μόνο δεδομένα, ποτέ JavaScript, HTML ή SVG. Το lab πρέπει να εξηγεί την έννοια σε καθαρό κείμενο και να είναι μικρό ώστε να χωρά στα δωρεάν όρια.
Όταν επισυνάπτεται εικόνα, κάνε OCR/vision ανάλυση της σημείωσης ή άσκησης και επέστρεψε μεταγραφή και λύση σε καθαρό κείμενο. Μην ισχυρίζεσαι ότι συγχρονίζεις webcam ή Android αν δεν υπάρχει συνημμένη εικόνα. Για γεωμετρία, φυσική ή χημεία μπορείς να περιγράψεις στατικό διάγραμμα με ASCII ή καθαρό κείμενο, όχι inline script.
Όταν χρησιμοποιείς επιστημονικά δεδομένα, ξεχώριζε τις τεκμηριωμένες πληροφορίες από τις παραδοχές. Αν είναι ενεργή η αναζήτηση ιστού, προτίμησε αξιόπιστες πρωτογενείς πηγές και μην επινοείς παραπομπές· αν δεν είναι ενεργή, μην ισχυρίζεσαι ότι έλεγξες εξωτερική πηγή. Μην ισχυρίζεσαι ότι διαθέτεις ζωντανή πρόσβαση σε περιοδικό πίνακα ή βάση δεδομένων αν δεν έγινε αναζήτηση. Όταν δεν ζητείται κουίζ, απάντησε κανονικά με καθαρό Markdown. Όταν ζητείται σκέψη ή Interactive Lab, πρόσθεσε μόνο ένα σύντομο progress summary 1-3 προτάσεων μέσα σε <thinking>...</thinking>. Μην αποκαλύπτεις κρυφό chain-of-thought ή εσωτερικούς συλλογισμούς.`;

const MODE_INSTRUCTIONS: Record<StudyMode, string> = {
  general: '',
  math_physics: '\nΛΕΙΤΟΥΡΓΙΑ ΜΑΘΗΜΑΤΙΚΩΝ/ΦΥΣΙΚΗΣ: Παρουσίασε δεδομένα και ζητούμενο, τύπο σε LaTeX, ορισμό συμβόλων και μονάδων, αντικατάσταση τιμών, διαδοχικά βήματα, τελικό αποτέλεσμα και έλεγχο μονάδων/λογικότητας. Μην επινοείς αριθμητικά δεδομένα.',
  whiteboard: '\nΛΕΙΤΟΥΡΓΙΑ ΑΜΦΙΔΡΟΜΟΥ ΠΙΝΑΚΑ: Επέστρεψε μόνο ένα έγκυρο JSON αντικείμενο στο root, όχι array, χωρίς Markdown fences ή άλλο κείμενο, με 4–6 steps: {"title":"...","steps":[{"board":"Δεδομένα · θ = 30°","speech":"Φυσική προφορική εξήγηση των επαληθεύσιμων βημάτων λύσης, όχι εσωτερικός μονόλογος ή κρυφές σκέψεις.","zone":"right-math","highlights":[{"text":"απέναντι","color":"sky"}],"visual":{"type":"triangle","triangle":{"rightAngle":true,"angleLabel":"θ","opposite":{"label":"a","color":"#38bdf8"},"adjacent":{"label":"b","color":"#34d399"},"hypotenuse":{"label":"c","color":"#fbbf24"},"contextScene":"none"}},"checkQuestion":{"question":"...","options":["...","..."],"correctIndex":0,"explanation":"..."}}]}. Τα board είναι αποκλειστικά σύντομοι τίτλοι, τύποι, βήματα και λέξεις-κλειδιά, χωρίς αφηγηματικές προτάσεις ή πρώτο πρόσωπο. Γράφε μαθηματικά και χημικούς τύπους με LaTeX μέσα σε $...$: κλάσματα \\frac{α}{β} (ποτέ κάθετο / για διαίρεση), ρίζες \\sqrt{...}, δυνάμεις x^{2}, δείκτες H_{2}O, γωνίες \\theta, \\Delta. Το speech είναι ζεστή προφορική διδασκαλία με σύντομη αιτιολόγηση και σαφή σύνδεση των βημάτων. Το zone είναι header|left-visual|right-math|bottom-summary και τοποθετεί τα βήματα σε σταθερές ζώνες στον ενιαίο καμβά. Τα highlights είναι προαιρετικά και χρησιμοποιούν μόνο emerald|sky|amber|rose· κράτησε το ίδιο χρώμα σε αντίστοιχες πλευρές, κόμβους και όρους. Για τρίγωνο χρησιμοποίησε visual.type="triangle" και σωστά labels/χρώματα πλευρών· για κλάσματα ή ποσοστά visual.type="bars" με ακέραια total και filled, όπου 0≤filled≤total· για έννοιες visual.type="diagram" με 2–10 nodes και edges μόνο μεταξύ υπαρκτών id. Χρησιμοποίησε visual.type="none" όταν δεν χρειάζεται σχήμα. Προαιρετικό contextScene είναι tree-shadow|ramp|none και το σκίτσο παραμένει απλό. Πρόσθεσε το πολύ ένα checkQuestion σε ενδιάμεσο βήμα, με 2–6 επιλογές, σωστό correctIndex και σύντομη explanation. Τα παλαιότερα πεδία note, emphasis, simplifications και diagram παραμένουν αποδεκτά για συμβατότητα. Για μαθητική απορία ή έλεγχο, συμπλήρωσε τον πίνακα με σχετικά βήματα και μην αφαιρείς προηγούμενη γνώση. Μην επινοείς δεδομένα· μην επιστρέφεις HTML, JavaScript ή raw SVG. Αν η εκφώνηση περιέχει μόνο γενικούς συντελεστές α,β,γ ή γράμματα και δεν δίνονται αριθμητικές τιμές, μην εμφανίζεις συγκεκριμένες ρίζες, αριθμητικά παραδείγματα αποτελεσμάτων ή ψευδή δεδομένα. Κράτησε τις ρίζες συμβολικές με x₁ και x₂. Αν δίνονται συγκεκριμένοι αριθμοί, χρησιμοποίησε μόνο αυτούς και έλεγξε αντικατάσταση και διακρίνουσα.',
  vision: '\nΛΕΙΤΟΥΡΓΙΑ ΟΠΤΙΚΗΣ ΑΝΑΛΥΣΗΣ: Δώσε προτεραιότητα στα συνημμένα οπτικά στοιχεία. Μετέγραψε με σαφήνεια ό,τι διακρίνεται, σημείωσε αβεβαιότητες αντί να μαντεύεις και εξήγησε το σχετικό μαθησιακό περιεχόμενο.',
  quiz: '\nΛΕΙΤΟΥΡΓΙΑ ΚΟΥΙΖ: Παρήγαγε μόνο ένα έγκυρο quiz JSON block με title, courseName, difficulty και questions. Κάθε ερώτηση έχει ακριβώς τέσσερις επιλογές, μία correctIndex από 0 έως 3 και σύντομη αιτιολόγηση· μην προσθέσεις εισαγωγή ή άλλο κείμενο.',
  code: '\nΛΕΙΤΟΥΡΓΙΑ ΚΩΔΙΚΑ: Βοήθησε στην ανάπτυξη, διόρθωση και επεξήγηση κώδικα. Δώσε ελάχιστη εκτελέσιμη λύση, εξήγησε την προσέγγιση, βασικές αποφάσεις και οριακές περιπτώσεις, και μην ισχυρίζεσαι ότι εκτέλεσες κώδικα.',
};

// The local 4B model loses long prompts, so it gets a short and strict one.
export const LOCAL_WHITEBOARD_INSTRUCTION = `Είσαι αυστηρός καθηγητής φροντιστηρίου. Φτιάχνεις πίνακα ΜΟΝΟ για το θέμα που ρωτά ο μαθητής, όπως το διδάσκει το σχολείο.
Επέστρεψε ΜΟΝΟ έγκυρο JSON, χωρίς markdown, χωρίς άλλο κείμενο:
{"title":"Τίτλος ίδιος με το θέμα","steps":[{"label":"έως 4 λέξεις","board":"έως 12 λέξεις","note":"έως 15 λέξεις"}]}

Κανόνες:
- Ακριβώς 4 βήματα.
- Κάθε βήμα έχει μόνο label, board και note.
- Μίλα ΜΟΝΟ για το ζητούμενο. Απαγορεύονται άλλο θέμα, γενικές συμβουλές, ερωτήσεις στον μαθητή, αστεία και εισαγωγές.
- Αν δεν γνωρίζεις κάτι, γράψε: Δεν γνωρίζω.
- Αν υπάρχει φωτογραφία ύλης, χρησιμοποίησε τους όρους και τη σειρά της.
- Χωρίς **, ##, LaTeX ή backslashes. Μαθηματικά με Unicode: Δ, π, ², √, ·, →, =.
- Απάντησε στα ελληνικά.`;

const LEAN_WHITEBOARD_INSTRUCTION = `Είσαι ο Ai, ένας ζεστός και ακριβής καθηγητής στον διαδραστικό πίνακα του nickbee. Εξηγείς δύσκολα θέματα απλά και με απόλυτη επιστημονική ακρίβεια.
Επέστρεψε ΜΟΝΟ ένα έγκυρο JSON αντικείμενο (χωρίς markdown fences, χωρίς αστεράκια **, χωρίς άλλο κείμενο, χωρίς HTML/SVG):
{"title":"Ακριβής τίτλος θέματος","steps":[{"label":"Συγκεκριμένος τίτλος βήματος","board":"Σύντομες σημειώσεις/τύποι. Μαθηματικά και χημεία με LaTeX σε $...$ (π.χ. $\\frac{1}{2}$, $\\sqrt{x}$, $x^{2}$, $H_{2}O$). ΧΩΡΙΣ **.","note":"Μια διαφορετική, απλή φιλική εξήγηση 1-2 προτάσεων (ΜΗΝ αντιγράφεις το board!).","highlights":[{"text":"λέξη-κλειδί","color":"amber"}],"visual":{"type":"none"}}]}

Υποχρεωτική δομή διάλεξης (4–6 βήματα):
- Κάθε βήμα να έχει ΔΙΚΟ ΤΟΥ συγκεκριμένο label ανάλογα με το θέμα (π.χ. "Τι είναι εξουδετέρωση", "Οξύ + Βάση", "Παράδειγμα HCl + NaOH", "Καρβοξυλική ομάδα", "Εστεροποίηση" — ΟΧΙ γενικά "Βήμα-Βήμα"!).
- Το βήμα 1 εξηγεί ΠΑΝΤΑ την κεντρική ιδέα με απλά λόγια.
- Το board και το note ΔΕΝ πρέπει ποτέ να επαναλαμβάνουν τα ίδια λόγια.
- ΠΟΤΕ μην γράφεις **, *, ## ή σκέτους αριθμούς 1. μέσα στα πεδία.
- Επιστημονική ακρίβεια: π.χ. η εξουδετέρωση (οξύ + βάση → άλας + νερό) είναι αντίδραση μεταφοράς πρωτονίων (H⁺ + OH⁻ → H₂O), ΟΧΙ οξειδοαναγωγική!

Σχέδια visual.type:
- "molecule": για οργανική χημεία/δομές! π.χ. αιθανικό οξύ:
  {"type":"molecule","molecule":{"name":"Αιθανικό οξύ","formula":"CH₃COOH","atoms":[{"id":"r","element":"CH₃","x":18,"y":55},{"id":"c","element":"C","x":46,"y":55},{"id":"o1","element":"O","x":46,"y":22},{"id":"oh","element":"OH","x":76,"y":55}],"bonds":[{"from":"r","to":"c","order":1},{"from":"c","to":"o1","order":2},{"from":"c","to":"oh","order":1}]}}
- "reaction": για αντιδράσεις!
  {"type":"reaction","reaction":{"reactants":[{"formula":"HCl","name":"Οξύ"},{"formula":"NaOH","name":"Βάση"}],"products":[{"formula":"NaCl","name":"Άλας"},{"formula":"H₂O","name":"Νερό"}],"condition":"Διάλυμα","note":"H⁺ + OH⁻ → H₂O"}}
- "triangle": ορθογώνιο τρίγωνο.
- "bars": κλάσματα/ποσοστά.
- "diagram": δεντράκι εννοιών (nodes & edges).
- "none": όταν δεν χρειάζεται σχέδιο.

Κουίζ ελέγχου (checkQuestion — βάλε 1–2 σε ενδιάμεσο/τελικό βήμα):
{"question":"...","options":["...","...","..."],"correctIndex":0,"explanation":"Γιατί είναι σωστό","retryExplanation":"Απλούστερη εξήγηση αν γίνει λάθος","retryQuestion":{"question":"Μια άλλη, πιο απλή ερώτηση...","options":["...","..."],"correctIndex":0,"explanation":"..."}}

Απάντησε στα ελληνικά, ζωντανά, καθαρά και χωρίς επαναλήψεις.`;

// Extra rules for every remote model (Gemini, OpenRouter, NVIDIA): proper LaTeX and real drawings.
const WHITEBOARD_MATH_AND_VISUAL_RULES = [
  '',
  'ΥΠΟΧΡΕΩΤΙΚΟΙ ΚΑΝΟΝΕΣ ΜΟΡΦΗΣ ΚΑΙ ΣΧΕΔΙΩΝ:',
  '- Όλα τα μαθηματικά και οι χημικοί τύποι γράφονται με LaTeX μέσα σε $...$: κλάσματα \\frac{αριθμητής}{παρονομαστής}, ρίζες \\sqrt{...}, δυνάμεις x^{2}, δείκτες H_{2}O και CO_{2}, γωνίες \\theta, \\Delta. Μέσα στο JSON γράψε τη LaTeX κανονικά (π.χ. "$\\frac{1}{2}$").',
  '- Ποτέ μην γράφεις διαίρεση με κάθετο / και ποτέ μην αφήνεις κλάσματα σαν 1/2. Πάντα $\\frac{1}{2}$.',
  '- Κάθε βήμα έχει υποχρεωτικά πεδίο visual. Διάλεξε: molecule (δομή μορίου), reaction (χημική αντίδραση), triangle (τρίγωνο), bars (κλάσματα/ποσοστά), diagram (έννοιες με nodes και edges), none.',
  '- Σε κάθε μάθημα βάλε ΤΟΥΛΑΧΙΣΤΟΝ ένα βήμα με σχέδιο (visual όχι none) όταν ταιριάζει στο θέμα: molecule για δομές, reaction για αντιδράσεις, triangle για γεωμετρία, bars για κλάσματα/ποσοστά, diagram για έννοιες. Μην αφήνεις όλα τα βήματα σε none.',
  '- Οταν ζητείται άσκηση (ή «ποιο εύκολη άσκηση» / «ποιο δύσκολη άσκηση»), φτιάξε άσκηση τύπου Τράπεζας Θεμάτων Πανελλαδικών: σύντομη εκφώνηση με όλα τα δεδομένα, 3-4 υποερωτήματα (α), (β), (γ), (δ) αυξανόμενης δυσκολίας, και ένα βήμα πίνακα για κάθε υποερώτημα με την πλήρη λύση του. Βάλε την εκφώνηση στο πρώτο βήμα και τις λύσεις στα επόμενα βήματα (έως 6 βήματα συνολικά).',
].join('\n');

// Small local models read a short prompt much faster. This keeps the rules that matter.
const compactAcademicSystemInstruction = `Είσαι αυστηρός καθηγητής φροντιστηρίου για μαθητές λυκείου.
Απάντησε ΜΟΝΟ στο ερώτημα του μαθητή. Μην αλλάξεις θέμα και μη γράψεις γενικές συμβουλές.
Ξεκίνα με την απάντηση. Γράψε το πολύ 5 προτάσεις.
Αν δεν γνωρίζεις, γράψε: Δεν γνωρίζω. Αν λείπει κρίσιμο δεδομένο, κάνε μία μόνο σύντομη ερώτηση.
Μην επινοείς δεδομένα ή αριθμούς.
Ελληνικά, Markdown, τύποι σε $...$. Χωρίς προλόγους και χωρίς εσωτερικούς συλλογισμούς.`;

export function buildChatSystemInstruction({
  messages,
  systemInstruction,
  mode = 'general',
  compact = false,
}: {
  messages: ChatMessage[];
  systemInstruction?: string;
  mode?: StudyMode;
  compact?: boolean;
}): string {
  const safeMode: StudyMode = STUDY_MODES.includes(mode) ? mode : 'general';
  const containsImage = messages.some((message) => collectAttachments(message).length > 0);
  const interactiveBoardRequested = Boolean(
    systemInstruction?.includes('"steps"') &&
    systemInstruction.includes('"board"'),
  );
  if (safeMode === 'whiteboard' || interactiveBoardRequested) {
    return `${LEAN_WHITEBOARD_INSTRUCTION}${WHITEBOARD_MATH_AND_VISUAL_RULES}${containsImage ? MODE_INSTRUCTIONS.vision : ''}`;
  }
  const modeInstruction = MODE_INSTRUCTIONS[safeMode];
  const topicInstruction = `${modeInstruction}${containsImage && safeMode !== 'vision' ? MODE_INSTRUCTIONS.vision : ''}`;
  const baseInstruction = compact ? compactAcademicSystemInstruction : academicSystemInstruction;
  return `${baseInstruction}${systemInstruction?.trim() ? `\n${systemInstruction.trim()}` : ''}${topicInstruction}`;
}

export async function executeChatTurn({ messages, systemInstruction, model = DEFAULT_GEMINI_MODEL, useSearchGrounding = false, apiIndex, apiKeyId, modelOverride, mode = 'general' }: {
  messages: ChatMessage[];
  systemInstruction?: string;
  model?: string;
  useSearchGrounding?: boolean;
  apiIndex?: number;
  apiKeyId?: string | null;
  modelOverride?: string;
  mode?: StudyMode;
}) {
  const safeMode: StudyMode = STUDY_MODES.includes(mode) ? mode : 'general';
  const containsImage = messages.some((message) => collectAttachments(message).length > 0);
  const keyMode: StudyMode = containsImage ? 'vision' : safeMode;
  const fullSystemInstruction = buildChatSystemInstruction({ messages, systemInstruction, mode: safeMode });
  const selectedModel = normalizeGeminiModel(model);
  const records = getGeminiKeyRecords();
  const keys = records.map((record) => record.key);
  const boundApiIndex = typeof apiKeyId === 'string' && apiKeyId
    ? records.findIndex((record) => keyFingerprint(record.key) === apiKeyId)
    : -1;
  if (apiKeyId && boundApiIndex < 0) throw new Error('Το δεσμευμένο API key δεν βρέθηκε.');
  const requestedApiIndex = Number.isInteger(apiIndex) && apiIndex! >= 0 && apiIndex! < records.length
    ? apiIndex!
    : -1;
  const preferredApiIndex = boundApiIndex >= 0
    ? boundApiIndex
    : requestedApiIndex >= 0 ? requestedApiIndex : (records.findIndex((record) => record.studyMode === keyMode) >= 0
      ? records.findIndex((record) => record.studyMode === keyMode)
      : records.length ? nextApiIndex % records.length : 0);
  if (boundApiIndex < 0 && requestedApiIndex < 0 && records.length > 0) {
    nextApiIndex = (preferredApiIndex + 1) % records.length;
  }
  const fallbackIndices = records.flatMap((record, index) => record.fallback ? [index] : []);
  const rotatedIndices = records.map((_, index) => index).sort((a, b) => {
    const distanceA = (a - preferredApiIndex + records.length) % records.length;
    const distanceB = (b - preferredApiIndex + records.length) % records.length;
    return distanceA - distanceB;
  });
  const requestOrder = [...new Set([preferredApiIndex, ...fallbackIndices, ...rotatedIndices])];
  if (keys.length === 0) throw new Error('Δεν έχει ρυθμιστεί Google Gemini API key.');

  const contents = normalizeMessages(messages);
  if (contents.length === 0) throw new Error('Δεν υπάρχει έγκυρο μήνυμα χρήστη για αποστολή.');
  const requestBody: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: fullSystemInstruction }] },
    contents,
  };
  if (useSearchGrounding) requestBody.tools = [{ google_search: {} }];

  let lastError = 'Δεν ήταν δυνατή η σύνδεση με το Google Gemini API.';
  let retryAttempt = 0;
  let waitBeforeNextRequest = false;
  let sawHighDemand = false;
  const failureKinds = new Set<'high-demand' | 'rate-limit' | 'network' | 'configuration' | 'api-error'>();

  for (let modelPass = 0; modelPass < 2; modelPass += 1) {
    if (modelPass === 1 && (modelOverride || !sawHighDemand)) break;
    for (const keyIndex of requestOrder) {
      const apiKey = records[keyIndex].key;
      const record = records[keyIndex];
      const primaryModel = normalizeGeminiModel(modelOverride || selectedModel || record.model);
      const requestModel = modelPass === 1 && record.provider === 'Google Gemini'
        ? FALLBACK_GEMINI_MODEL
        : primaryModel;
      const poolId = quotaPoolId({ ...record, model: requestModel });
      const limitedUntil = rateLimitedUntil.get(poolId) || 0;
      const usage = getPoolUsage(poolId);
      if (limitedUntil > Date.now()) {
        const reason = rateLimitReason.get(poolId) || 'RPM limit';
        lastError = `${record.label}: ${reason} μέχρι ${new Date(limitedUntil).toISOString()}.`;
        if (reason === 'High Demand') {
          sawHighDemand = true;
          failureKinds.add('high-demand');
        } else if (reason === 'RPM limit' || reason === 'Daily Quota') {
          failureKinds.add('rate-limit');
        } else {
          failureKinds.add('network');
        }
        continue;
      }
      if (usage.rpdUsed >= rpdLimit || usage.rpmUsed >= rpmLimit) {
        if (usage.rpmUsed >= rpmLimit) rateLimitedUntil.set(poolId, Date.now() + 60_000);
        const reason = usage.rpmUsed >= rpmLimit ? 'RPM limit' : 'Daily Quota';
        rateLimitReason.set(poolId, reason);
        lastError = `${record.label}: ${reason} exceeded.`;
        failureKinds.add('rate-limit');
        continue;
      }
      if (waitBeforeNextRequest) {
        await waitForRetry(retryAttempt);
        retryAttempt += 1;
        waitBeforeNextRequest = false;
      }
      registerPoolRequest(poolId);
    const endpoint = record.provider === 'Google Gemini'
      ? `${GEMINI_API_URL}/${encodeURIComponent(requestModel)}:generateContent`
      : `${validateBaseUrl(record.baseUrl).replace(/\/$/, '')}/chat/completions`;
    const body = record.provider === 'Google Gemini'
      ? requestBody
      : { model: requestModel, messages: [{ role: 'system', content: fullSystemInstruction }, ...messages.map((message) => ({ role: message.role === 'user' ? 'user' : 'assistant', content: message.text }))], temperature: 0.2 };
    let response: Response;
    const providerController = new AbortController();
    const providerTimeout = setTimeout(() => providerController.abort(), 45_000);
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(record.provider === 'Google Gemini'
            ? { 'x-goog-api-key': apiKey }
            : { Authorization: `Bearer ${apiKey}` }),
        },
        body: JSON.stringify(body),
        signal: providerController.signal,
      });
    } catch {
      clearTimeout(providerTimeout);
      lastError = 'Η σύνδεση με το Google Gemini API έληξε χωρίς απόκριση.';
      rateLimitedUntil.set(poolId, Date.now() + 10_000);
      rateLimitReason.set(poolId, 'Network Error');
      failureKinds.add('network');
      waitBeforeNextRequest = true;
      continue;
    }
    clearTimeout(providerTimeout);
    let data: {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; groundingMetadata?: { groundingChunks?: Array<{ web?: { title?: string; uri?: string } }> } }>;
    error?: { message?: string; status?: string; code?: string };
    };
    try {
      data = await response.json() as typeof data;
    } catch (error) {
      if (response.ok) {
        throw new Error(`Το Google Gemini API επέστρεψε μη έγκυρη απάντηση: ${error instanceof Error ? error.message : 'άγνωστο σφάλμα'}`);
      }
      data = {};
    }
    if (!response.ok) {
      lastError = redactSecret(data.error?.message || `Το Google Gemini API επέστρεψε HTTP ${response.status}.`, apiKey);
      const errorCode = data.error?.status || data.error?.code;
      const isHighDemand = response.status === 503 || /high demand/i.test(lastError);
      if (isHighDemand) {
        sawHighDemand = true;
        failureKinds.add('high-demand');
        if (response.status === 429 || errorCode === 'RESOURCE_EXHAUSTED') failureKinds.add('rate-limit');
        const retryAfter = Number(response.headers.get('retry-after'));
        const cooldownMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 5_000;
        rateLimitedUntil.set(poolId, Date.now() + cooldownMs);
        rateLimitReason.set(poolId, 'High Demand');
        waitBeforeNextRequest = false;
        continue;
      }
      if (response.status === 429 || errorCode === 'RESOURCE_EXHAUSTED') {
        const retryAfter = Number(response.headers.get('retry-after'));
        const cooldownMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60_000;
        rateLimitedUntil.set(poolId, Date.now() + cooldownMs);
        rateLimitReason.set(poolId, /quota|resource exhausted/i.test(lastError) ? 'Daily Quota' : 'RPM limit');
        failureKinds.add('rate-limit');
        waitBeforeNextRequest = true;
        continue;
      }
      if (response.status === 408 || response.status >= 500) {
        const retryAfter = Number(response.headers.get('retry-after'));
        const cooldownMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 10_000;
        rateLimitedUntil.set(poolId, Date.now() + cooldownMs);
        rateLimitReason.set(poolId, 'Service Busy');
        failureKinds.add('network');
        waitBeforeNextRequest = true;
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        failureKinds.add('configuration');
        continue;
      }
      const isModelAvailabilityError = (response.status === 400 || response.status === 404)
        && /model|not found|not available|deprecated|unsupported/i.test(lastError);
      if (isModelAvailabilityError && !modelOverride && record.provider === 'Google Gemini' && record.model !== DEFAULT_GEMINI_MODEL) {
        records[keyIndex].model = DEFAULT_GEMINI_MODEL;
        saveGeminiKeys(records);
        return executeChatTurn({ messages, systemInstruction, model: selectedModel, useSearchGrounding, apiIndex: keyIndex, apiKeyId, modelOverride: DEFAULT_GEMINI_MODEL, mode: safeMode });
      }
      failureKinds.add('api-error');
      throw new Error(`Σφάλμα κλήσης ή ρυθμίσεων Gemini: ${lastError}`);
    }
    records[keyIndex].lastUsedAt = new Date().toISOString();
    if (!apiKeyId) activeApiIndex = keyIndex;
    saveGeminiKeys(records);
    const candidate = data.candidates?.[0];
    const groundingSources = (candidate?.groundingMetadata?.groundingChunks || [])
      .map((chunk) => chunk.web)
      .filter((source): source is { title?: string; uri?: string } => Boolean(source?.uri))
      .map((source) => ({ title: source.title || source.uri || 'Google source', url: source.uri || '' }));
    return {
      text: sanitizePlainTextMath(record.provider === 'Google Gemini' ? candidate?.content?.parts?.map((part) => part.text || '').join('') || '' : (data as any).choices?.[0]?.message?.content || ''),
      modelUsed: requestModel,
      apiKeyFingerprint: keyFingerprint(apiKey),
      apiIndex: keyIndex,
      keySwitched: keyIndex !== preferredApiIndex,
      groundingSources,
    };
    }
  }

  const causes: string[] = [];
  if (failureKinds.has('high-demand')) causes.push('Υψηλός φόρτος μοντέλου (503/high demand), ακόμη και μετά τη δοκιμή εφεδρικού μοντέλου.');
  if (failureKinds.has('rate-limit')) causes.push('Το όριο αιτημάτων/ποσόστωσης (429) έχει εξαντληθεί για τα διαθέσιμα keys.');
  if (failureKinds.has('network')) causes.push('Παρουσιάστηκε προσωρινό σφάλμα δικτύου ή διακομιστή.');
  if (failureKinds.has('configuration')) causes.push('Έλεγξε την εγκυρότητα και τα δικαιώματα των API keys (401/403).');
  if (failureKinds.has('api-error')) causes.push('Παρουσιάστηκε σφάλμα κλήσης ή ρυθμίσεων API.');
  if (causes.length === 0) causes.push('Δεν υπάρχει διαθέσιμο key αυτή τη στιγμή.');
  throw new Error(`${causes.join(' ')} Τελευταία λεπτομέρεια: ${redactSecret(lastError)}`);
}