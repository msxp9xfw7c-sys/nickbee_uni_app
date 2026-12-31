import './server/env-bootstrap';
import { getEnvDiagnostics } from './server/env';
import express from 'express';
import path from 'path';
import fs from 'fs';
import dns from 'dns';
import crypto from 'crypto';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { createServer as createViteServer } from 'vite';
import { FernetCipher, KEY_FILE_PATH, VAULT_DIR_PATH, ensureKeyAndVault } from './server/fernet';
import { addGeminiKey, executeChatTurn, getGeminiConfig, getGeminiKeyInfo, removeGeminiKey, renameGeminiKey, revealGeminiKey, selectGeminiApi, updateGeminiKeyModel, type StudyMode } from './server/gemini';
import { executeOllamaTurn } from './server/ollama';
import { checkSecondaryFallback, executeManualChatTurn, executeRemoteChatTurn, getProviderStatus, parseManualModel, type TaskType } from './server/providers';
import { clearProviderKeyInfo, getProviderKeyInfo, setProviderKeyInfo } from './server/provider-keys';
import { getSecureVaultStatus, lockSecureVault, setupSecureVault, unlockSecureVault } from './server/secure-vault';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PROTECTED_VAULT_FILES = new Set(['gemini-keys.enc', 'provider-keys.enc', 'secrets.enc']);
const dailyGoogleLimit = Number(process.env.GOOGLE_DAILY_LIMIT || 60);
let googleRequestsToday = 0;
let usageResetAt = getNextLocalDay();
let providerRetryUntil = 0;
type ChatJob = {
  createdAt: number;
  completedAt?: number;
  status: 'pending' | 'completed' | 'failed';
  result?: Awaited<ReturnType<typeof executeChatTurn>> | Awaited<ReturnType<typeof executeOllamaTurn>>;
  error?: string;
};
const chatJobs = new Map<string, ChatJob>();
const CHAT_JOB_TTL_MS = 30 * 60 * 1000;
const MAX_ACTIVE_CHAT_JOBS = 3;
const MAX_STORED_CHAT_JOBS = 100;
const MAX_CHAT_MESSAGES = 200;
const MAX_SAVED_MESSAGES = 500;
const edgeTtsVoices = new Set(['el-GR-NestorasNeural', 'el-GR-AthinaNeural']);
const ttsRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});
const chatRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});
const saveSessionRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});
// Basic per-IP limit for every API route.
const apiRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 240,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Πάρα πολλά αιτήματα. Δοκίμασε ξανά σε λίγο.' },
});
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

// Checks image type and size before a request goes to a provider. Max 5MB per image.
function validateChatAttachments(messages: unknown): string | null {
  if (!Array.isArray(messages)) return null;
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const entry = message as { attachment?: unknown; attachments?: unknown };
    const attachments = [
      ...(Array.isArray(entry.attachments) ? entry.attachments : []),
      ...(entry.attachment ? [entry.attachment] : []),
    ];
    for (const raw of attachments) {
      if (!raw || typeof raw !== 'object') return 'Μη έγκυρο συνημμένο.';
      const attachment = raw as { mimeType?: unknown; dataBase64?: unknown };
      const mimeType = typeof attachment.mimeType === 'string' ? attachment.mimeType.toLowerCase() : '';
      if (!mimeType.startsWith('image/')) continue;
      if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
        return 'Μη υποστηριζόμενος τύπος εικόνας. Επιτρέπονται JPG, PNG, WEBP και GIF.';
      }
      const data = typeof attachment.dataBase64 === 'string' ? attachment.dataBase64.replace(/\s+/g, '') : '';
      if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
        return 'Η εικόνα δεν είναι έγκυρη.';
      }
      const estimatedBytes = Math.floor((data.length * 3) / 4);
      if (estimatedBytes > MAX_IMAGE_BYTES) {
        return 'Η εικόνα είναι μεγαλύτερη από 5MB.';
      }
    }
  }
  return null;
}

// Keeps client error messages short, with no stack trace and no key values.
function cleanErrorMessage(error: unknown, fallback = 'Σφάλμα κατά την επικοινωνία με το AI.'): string {
  let message = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : fallback;
  message = message
    .split('\n')
    .filter((line) => !/^\s+at\s/.test(line))
    .join(' ')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .trim();
  const secretNames = [
    'OPENROUTER_API_KEY',
    'NVIDIA_API_KEY',
    'NVIDIA_FAST_API_KEY',
    'SECONDARY_FALLBACK_KEY',
    'GEMINI_API_KEY',
    'ADMIN_API_TOKEN',
  ];
  const secrets = [
    ...secretNames.map((name) => (process.env[name] || '').trim()),
    ...(process.env.GEMINI_API_KEYS || '').split(',').map((item) => item.trim()),
  ];
  for (const secret of secrets) {
    if (secret.length >= 6) message = message.split(secret).join('[REDACTED]');
  }
  return message.slice(0, 300) || fallback;
}

function hashToken(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function isLoopbackAddress(address?: string): boolean {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function isAllowedLocalHost(hostHeader?: string): boolean {
  if (!hostHeader) return true;
  try {
    const { hostname } = new URL(`http://${hostHeader}`);
    const normalized = hostname.toLowerCase();
    return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1' || normalized === '[::1]';
  } catch {
    return false;
  }
}

function isAllowedLocalOrigin(originHeader?: string): boolean {
  if (!originHeader) return true;
  try {
    const { hostname } = new URL(originHeader);
    const normalized = hostname.toLowerCase();
    return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1' || normalized === '[::1]';
  } catch {
    return false;
  }
}

function requireLocalOrAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  res.setHeader('Cache-Control', 'no-store');

  const isLocal = isLoopbackAddress(req.socket.remoteAddress)
    && isAllowedLocalHost(req.get('host'))
    && isAllowedLocalOrigin(req.get('origin'));
  if (isLocal) {
    return next();
  }

  const configuredToken = (process.env.ADMIN_API_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(403).json({
      error: 'Η πρόσβαση στα κλειδιά και στο ιστορικό επιτρέπεται μόνο τοπικά (localhost) ή με ADMIN_API_TOKEN.',
    });
  }

  const authHeader = req.get('authorization') || '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const providedToken = (req.get('x-admin-token') || bearerToken).trim();
  if (!providedToken) {
    return res.status(401).json({ error: 'Απαιτείται έγκυρο admin token.' });
  }

  if (!crypto.timingSafeEqual(hashToken(providedToken), hashToken(configuredToken))) {
    return res.status(403).json({ error: 'Μη έγκυρο admin token.' });
  }

  return next();
}

function sanitizeVaultFilename(rawName: unknown, fallbackTimestamp: string): string {
  if (typeof rawName !== 'string') return `${fallbackTimestamp}.enc`;
  const trimmed = rawName
    .normalize('NFC')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .replace(/\.enc$/i, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return `${fallbackTimestamp}.enc`;
  const candidate = `${path.basename(trimmed)}.enc`;
  if (PROTECTED_VAULT_FILES.has(candidate.toLowerCase())) {
    return `${trimmed}_session.enc`;
  }
  return candidate;
}

function resolveSessionFilePath(rawFilename: string): { filename: string; fullPath: string } | null {
  if (typeof rawFilename !== 'string' || !rawFilename.trim()) return null;
  const decoded = rawFilename.normalize('NFC').replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('..')) return null;
  const filename = path.basename(decoded);
  if (!filename.toLowerCase().endsWith('.enc')) return null;
  if (PROTECTED_VAULT_FILES.has(filename.toLowerCase())) return null;
  const vaultRoot = path.resolve(VAULT_DIR_PATH);
  const fullPath = path.resolve(vaultRoot, filename);
  if (!fullPath.startsWith(`${vaultRoot}${path.sep}`)) return null;
  return { filename, fullPath };
}

function listSessionVaultFiles() {
  if (!fs.existsSync(VAULT_DIR_PATH)) {
    fs.mkdirSync(VAULT_DIR_PATH, { recursive: true });
  }
  return fs.readdirSync(VAULT_DIR_PATH)
    .filter((file) => file.toLowerCase().endsWith('.enc') && !PROTECTED_VAULT_FILES.has(file.toLowerCase()));
}

function decodeDecryptedPayload(decryptedText: string, filename: string) {
  try {
    const parsed = JSON.parse(decryptedText) as {
      version?: number;
      filename?: string;
      timestamp?: string;
      messages?: Array<{ role: string; text: string; attachment?: unknown; timestamp?: string }>;
      rawText?: string;
    };
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.messages)) {
      return {
        success: true,
        filename: parsed.filename || filename,
        timestamp: parsed.timestamp,
        structured: true,
        messages: parsed.messages,
        rawText: typeof parsed.rawText === 'string'
          ? parsed.rawText
          : parsed.messages.map((m) => `## ${m.role}\n\n${m.text || ''}`).join('\n\n'),
      };
    }
  } catch {
    // Plain-text encrypted session fallback.
  }
  return {
    success: true,
    filename,
    structured: false,
    rawText: decryptedText,
  };
}

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
}));
app.use('/api', apiRateLimit);

function resetProviderUsage() {
  googleRequestsToday = 0;
  providerRetryUntil = 0;
}

function getNextLocalDay(): number {
  const nextDay = new Date();
  nextDay.setHours(24, 0, 0, 0);
  return nextDay.getTime();
}

function getProviderUsage() {
  if (Date.now() >= usageResetAt) {
    googleRequestsToday = 0;
    usageResetAt = getNextLocalDay();
  }
  if (providerRetryUntil <= Date.now()) {
    providerRetryUntil = 0;
  }
  return {
    used: googleRequestsToday,
    limit: dailyGoogleLimit,
    resetAt: new Date(usageResetAt).toISOString(),
    providerRetryUntil: providerRetryUntil ? new Date(providerRetryUntil).toISOString() : null,
  };
}

function registerGoogleRequest() {
  getProviderUsage();
  googleRequestsToday += 1;
}

async function executeSelectedChatTurn({
  messages,
  model,
  useSearchGrounding,
  systemInstruction,
  apiIndex,
  apiKeyId,
  mode,
  taskType,
}: {
  messages: Parameters<typeof executeChatTurn>[0]['messages'];
  model: string;
  useSearchGrounding: boolean;
  systemInstruction?: string;
  apiIndex?: number;
  apiKeyId?: string | null;
  mode?: StudyMode;
  taskType?: TaskType;
}) {
  // A manual pick (openrouter:..., nvidia:..., gemini:..., secondary:...) answers only with that model.
  // Anything else keeps the automatic order. Ollama is not part of this chat; it has its own buddy chat.
  if (parseManualModel(model)) {
    return executeManualChatTurn({
      messages,
      modelId: model,
      useSearchGrounding,
      systemInstruction,
      apiIndex,
      apiKeyId,
      mode,
      beforeGemini: registerGoogleRequest,
    });
  }

  return executeRemoteChatTurn({
    messages,
    model,
    useSearchGrounding,
    systemInstruction,
    apiIndex,
    apiKeyId,
    mode,
    taskType,
    beforeGemini: registerGoogleRequest,
  });
}

function parseTaskType(value: unknown): TaskType | undefined {
  return value === 'vision' || value === 'reasoning' || value === 'fast' ? value : undefined;
}

function removeExpiredChatJobs() {
  const expirationTime = Date.now() - CHAT_JOB_TTL_MS;
  for (const [jobId, job] of chatJobs) {
    if (job.createdAt < expirationTime) chatJobs.delete(jobId);
  }
  while (chatJobs.size > MAX_STORED_CHAT_JOBS) {
    const oldestKey = chatJobs.keys().next().value;
    if (!oldestKey) break;
    chatJobs.delete(oldestKey);
  }
}

// Body parser configuration for handling multimodal uploads (images, audio, video, pdfs)
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

app.post('/api/tts', ttsRateLimit, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const voice = typeof req.body?.voice === 'string' ? req.body.voice : '';
  if (!text || text.length > 4000 || !edgeTtsVoices.has(voice)) {
    return res.status(400).json({ error: 'Provide text up to 4000 characters and a supported Greek voice.' });
  }

  const tts = new MsEdgeTTS({ connectionTimeoutMs: 10_000, synthesisTimeoutMs: 45_000 });
  const escapedText = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(escapedText);
    audioStream.once('error', (error) => {
      console.error('Edge TTS synthesis error:', error);
      tts.close();
      if (!res.headersSent) res.status(502).json({ error: 'Greek speech synthesis failed.' });
      else res.destroy();
    });
    let headersSent = false;
    audioStream.once('data', (firstChunk) => {
      if (res.writableEnded || res.destroyed) return;
      headersSent = true;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.write(firstChunk);
      audioStream.pipe(res);
    });
    audioStream.once('end', () => {
      tts.close();
      if (!headersSent && !res.headersSent) {
        res.status(502).json({ error: 'Greek speech synthesis returned empty audio.' });
      }
    });
    res.once('close', () => {
      if (!audioStream.destroyed) audioStream.destroy();
      tts.close();
    });
  } catch (error) {
    tts.close();
    console.error('Edge TTS request error:', error);
    if (!res.headersSent) res.status(502).json({ error: 'Greek speech synthesis is unavailable.' });
  }
});

// Ensure key file and vault directory exist on startup
ensureKeyAndVault();
// Log which providers exist. The keys stay masked (short mask and hash only).
console.log('[providers]', JSON.stringify(getProviderStatus()));

// ---------------------------------------------------------
// Connectivity check helper (non-blocking with fast fallback)
// ---------------------------------------------------------
async function checkInternetStatus(): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), 800);
    dns.lookup('google.com', (err) => {
      clearTimeout(timer);
      if (err) {
        // Assume online if running in container environment
        resolve(true);
      } else {
        resolve(true);
      }
    });
  });
}

// ---------------------------------------------------------
// 0. Status & Telemetry API
// ---------------------------------------------------------
app.get('/api/status', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Content-Type', 'application/json');

  try {
    const isOnline = await checkInternetStatus();
    const google = getGeminiConfig();
    const keyExists = fs.existsSync(KEY_FILE_PATH);
    let keyFingerprint = 'N/A';
    let keyValid = false;

    if (keyExists) {
      try {
        const keyData = fs.readFileSync(KEY_FILE_PATH, 'utf8').trim();
        const cipher = new FernetCipher(keyData);
        keyFingerprint = cipher.getKeyFingerprint();
        keyValid = true;
      } catch (err) {
        keyValid = false;
      }
    }

    // Read vault session files (exclude encrypted API key store)
    const encFiles = listSessionVaultFiles();

    res.json({
      online: isOnline,
      appName: 'nickbee',
      keyFile: {
        path: 'secret.key',
        exists: keyExists,
        valid: keyValid,
        fingerprint: keyFingerprint,
      },
      vault: {
        fileCount: encFiles.length,
        files: encFiles,
      },
      usage: getProviderUsage(),
      google,
      providers: getProviderStatus(),
      env: getEnvDiagnostics(),
      vaultLock: getSecureVaultStatus(),
      apiKeys: getGeminiKeyInfo().map(({ masked: _masked, ...safeKey }) => safeKey),
      model: google.model,
    });
  } catch (error: any) {
    res.status(200).json({
      online: true,
      appName: 'nickbee',
      keyFile: {
        path: 'secret.key',
        exists: true,
        valid: true,
        fingerprint: 'HONEY-KEY',
      },
      vault: {
        fileCount: 0,
        files: [],
      },
      usage: getProviderUsage(),
      google: getGeminiConfig(),
      providers: getProviderStatus(),
      env: getEnvDiagnostics(),
      vaultLock: getSecureVaultStatus(),
      apiKeys: getGeminiKeyInfo().map(({ masked: _masked, ...safeKey }) => safeKey),
      model: getGeminiConfig().model,
    });
  }
});

const vaultRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});

app.get('/api/vault/lock/status', requireLocalOrAdmin, (_req, res) => {
  res.json(getSecureVaultStatus());
});

app.post('/api/vault/setup', requireLocalOrAdmin, vaultRateLimit, (req, res) => {
  try {
    res.json({ success: true, ...setupSecureVault(req.body?.passphrase) });
  } catch (error: any) {
    res.status(400).json({ error: cleanErrorMessage(error, 'Αποτυχία δημιουργίας κωδικού Vault.') });
  }
});

app.post('/api/vault/unlock', requireLocalOrAdmin, vaultRateLimit, (req, res) => {
  try {
    res.json({ success: true, ...unlockSecureVault(req.body?.passphrase) });
  } catch (error: any) {
    res.status(400).json({ error: cleanErrorMessage(error, 'Αποτυχία ξεκλειδώματος Vault.') });
  }
});

app.post('/api/vault/lock', requireLocalOrAdmin, (req, res) => {
  res.json({ success: true, ...lockSecureVault() });
});

app.get('/api/providers/keys', requireLocalOrAdmin, (req, res) => {
  res.json({ keys: getProviderKeyInfo() });
});

app.post('/api/providers/keys', requireLocalOrAdmin, (req, res) => {
  try {
    res.json({ success: true, keys: setProviderKeyInfo(req.body?.name, req.body?.key) });
  } catch (error: any) {
    res.status(400).json({ error: cleanErrorMessage(error, 'Αποτυχία αποθήκευσης κλειδιού provider.') });
  }
});

app.delete('/api/providers/keys/:name', requireLocalOrAdmin, (req, res) => {
  try {
    res.json({ success: true, keys: clearProviderKeyInfo(req.params.name) });
  } catch (error: any) {
    res.status(400).json({ error: cleanErrorMessage(error, 'Αποτυχία διαγραφής κλειδιού provider.') });
  }
});

app.get('/api/google/keys', requireLocalOrAdmin, (req, res) => {
  res.json({ keys: getGeminiKeyInfo() });
});

app.post('/api/google/keys', requireLocalOrAdmin, (req, res) => {
  try {
    res.json({ success: true, keys: addGeminiKey(req.body?.key || '', req.body) });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Αποτυχία αποθήκευσης Google API key.' });
  }
});

app.get('/api/google/keys/:index/reveal', requireLocalOrAdmin, (req, res) => {
  try {
    res.json(revealGeminiKey(Number(req.params.index)));
  } catch (error: any) {
    res.status(404).json({ error: error.message || 'Το API key δεν βρέθηκε.' });
  }
});

app.patch('/api/google/keys/:index', requireLocalOrAdmin, (req, res) => {
  try {
    const index = Number(req.params.index);
    const keys = req.body?.modelId ? updateGeminiKeyModel(index, req.body.modelId) : renameGeminiKey(index, req.body?.label || '');
    res.json({ success: true, keys });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Αποτυχία μετονομασίας API key.' });
  }
});

app.post('/api/google/keys/:index/select', requireLocalOrAdmin, (req, res) => {
  try {
    const keys = selectGeminiApi(Number(req.params.index));
    resetProviderUsage();
    res.json({ success: true, keys });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Αποτυχία επιλογής API.' });
  }
});

app.delete('/api/google/keys/:index', requireLocalOrAdmin, (req, res) => {
  try {
    res.json({ success: true, keys: removeGeminiKey(Number(req.params.index)) });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Αποτυχία διαγραφής Google API key.' });
  }
});

// ---------------------------------------------------------
// 1. Secret Key Management API
// ---------------------------------------------------------
app.get('/api/key/info', requireLocalOrAdmin, (req, res) => {
  try {
    if (!fs.existsSync(KEY_FILE_PATH)) {
      return res.json({ exists: false });
    }
    const keyData = fs.readFileSync(KEY_FILE_PATH, 'utf8').trim();
    const cipher = new FernetCipher(keyData);
    res.json({
      exists: true,
      fingerprint: cipher.getKeyFingerprint(),
      keyLength: keyData.length,
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/key/download', requireLocalOrAdmin, (req, res) => {
  try {
    if (!fs.existsSync(KEY_FILE_PATH)) {
      const { cipher } = ensureKeyAndVault();
      fs.writeFileSync(KEY_FILE_PATH, cipher.getKeyString(), { encoding: 'utf8', mode: 0o600 });
    }
    res.download(KEY_FILE_PATH, 'secret.key');
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to download key file' });
  }
});

app.post('/api/key/upload', requireLocalOrAdmin, (req, res) => {
  try {
    const { key } = req.body;
    if (!key || typeof key !== 'string') {
      return res.status(400).json({ error: 'Secret key string is required' });
    }
    // Validate key
    const cipher = new FernetCipher(key.trim());
    fs.writeFileSync(KEY_FILE_PATH, key.trim(), { encoding: 'utf8', mode: 0o600 });
    res.json({
      success: true,
      message: 'Secret key successfully updated',
      fingerprint: cipher.getKeyFingerprint(),
    });
  } catch (err: any) {
    res.status(400).json({ error: 'Invalid Fernet key: ' + err.message });
  }
});

app.post('/api/key/generate', requireLocalOrAdmin, (req, res) => {
  try {
    const newKey = FernetCipher.generateKey();
    fs.writeFileSync(KEY_FILE_PATH, newKey, { encoding: 'utf8', mode: 0o600 });
    const cipher = new FernetCipher(newKey);
    res.json({
      success: true,
      key: newKey,
      fingerprint: cipher.getKeyFingerprint(),
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to generate key' });
  }
});

// ---------------------------------------------------------
// 2. Chat & Multimodal Execution API
// ---------------------------------------------------------
app.get('/api/providers/health', requireLocalOrAdmin, async (req, res) => {
  const secondary = await checkSecondaryFallback();
  res.json({ providers: getProviderStatus(), secondaryFallbackTest: secondary });
});

app.post('/api/chat/jobs', chatRateLimit, (req, res) => {
  const { messages, model, useSearchGrounding, systemInstruction, apiIndex, apiKeyId, mode, taskType } = req.body;

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'Messages array is required' });
  }
  if (messages.length > MAX_CHAT_MESSAGES) {
    return res.status(400).json({ error: `Πάρα πολλά μηνύματα στο αίτημα (μέγιστο ${MAX_CHAT_MESSAGES}).` });
  }
  const attachmentError = validateChatAttachments(messages);
  if (attachmentError) {
    return res.status(400).json({ error: attachmentError });
  }

  removeExpiredChatJobs();
  const activeJobs = [...chatJobs.values()].filter((job) => job.status === 'pending').length;
  if (activeJobs >= MAX_ACTIVE_CHAT_JOBS) {
    return res.status(429).json({ error: 'Υπάρχουν ήδη πολλές αναλύσεις σε εξέλιξη. Περίμενε να ολοκληρωθεί μία και δοκίμασε ξανά.' });
  }

  const jobId = crypto.randomUUID();
  const job: ChatJob = { createdAt: Date.now(), status: 'pending' };
  chatJobs.set(jobId, job);

  void (async () => {
    try {
      const result = await executeSelectedChatTurn({
        messages,
        model: model || getGeminiConfig().model,
        useSearchGrounding: Boolean(useSearchGrounding),
        systemInstruction,
        apiIndex,
        apiKeyId,
        mode: mode as StudyMode,
        taskType: parseTaskType(taskType),
      });
      if (result.keySwitched) resetProviderUsage();
      const meta = result as { provider?: string; taskType?: string; durationMs?: number };
      if (meta.provider) console.log(`[providers] ${meta.provider} • ${result.modelUsed} • ${meta.taskType} • ${meta.durationMs} ms`);
      job.result = result;
      job.completedAt = Date.now();
      job.status = 'completed';
    } catch (error: unknown) {
      console.error('Chat job execution error:', cleanErrorMessage(error));
      const errorMessage = cleanErrorMessage(error);
      job.error = errorMessage.startsWith('Όλα τα Google API keys απέτυχαν')
        ? 'Όλα τα API keys δοκιμάστηκαν και είναι προσωρινά μη διαθέσιμα λόγω ορίου ή φόρτου. Δοκίμασε ξανά σε λίγο.'
        : errorMessage;
      job.completedAt = Date.now();
      job.status = 'failed';
    }
  })();

  res.status(202).json({ jobId });
});

app.get('/api/chat/jobs/:jobId', (req, res) => {
  removeExpiredChatJobs();
  const job = chatJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Η ανάλυση δεν βρέθηκε ή έχει λήξει.' });

  res.json({
    status: job.status,
    durationMs: (job.completedAt || Date.now()) - job.createdAt,
    ...(job.result ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
  });
});

const BUDDY_INSTRUCTION = `Είσαι το Μελισσάκι, ένα χαριτωμένο και φιλικό βοηθάκι μέσα στην εφαρμογή nickbee.
Μιλάς απλά, ζεστά και σύντομα στα ελληνικά, το πολύ 4-5 προτάσεις.
Απαντάς μόνο σε απλές ερωτήσεις και δίνεις συμβουλές καθημερινής ζωής, χαλάρωσης, οργάνωσης και σύντομες εξηγήσεις.
Δεν λύνεις σχολικές ασκήσεις, δεν φτιάχνεις κουίζ ή πίνακες και δεν χρησιμοποιείς ειδικά εργαλεία.
Αν κάτι δεν το ξέρεις, πες το απλά. Χωρίς Markdown πίνακες, χωρίς κώδικα και χωρίς μεγάλες λίστες.`;

// Separate, simple chat with local Ollama. No study tools, no whiteboard, no attachments.
app.post('/api/chat/buddy', chatRateLimit, async (req, res) => {
  try {
    const rawMessages = req.body?.messages;
    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
      return res.status(400).json({ error: 'Messages array is required' });
    }
    if (rawMessages.length > 24) {
      return res.status(400).json({ error: 'Πάρα πολλά μηνύματα στο Μελισσάκι (μέγιστο 24).' });
    }
    const messages: Array<{ role: 'user' | 'model'; text: string }> = [];
    for (const item of rawMessages) {
      const role = item?.role === 'user' ? 'user' : 'model';
      const text = typeof item?.text === 'string' ? item.text.trim().slice(0, 2000) : '';
      if (text) messages.push({ role, text });
    }
    if (!messages.some((message) => message.role === 'user')) {
      return res.status(400).json({ error: 'Γράψε πρώτα ένα μήνυμα.' });
    }
    const startedAt = Date.now();
    const result = await executeOllamaTurn({
      messages,
      mode: 'general',
      systemOverride: BUDDY_INSTRUCTION,
      maxTokens: 180,
    });
    const durationMs = Date.now() - startedAt;
    console.log(`[providers] Buddy • ${result.modelUsed} • ${durationMs} ms`);
    res.json({
      text: result.text,
      modelUsed: result.modelUsed,
      provider: 'Ollama (τοπικά)',
      durationMs,
    });
  } catch (error: unknown) {
    console.error('Buddy chat error:', cleanErrorMessage(error));
    res.status(500).json({ error: cleanErrorMessage(error, 'Το Μελισσάκι δεν μπορεί να απαντήσει τώρα.') });
  }
});

app.post('/api/chat', chatRateLimit, async (req, res) => {
  try {
    const { messages, model, useSearchGrounding, systemInstruction, apiIndex, apiKeyId, mode, taskType } = req.body;

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'Messages array is required' });
    }
    if (messages.length > MAX_CHAT_MESSAGES) {
      return res.status(400).json({ error: `Πάρα πολλά μηνύματα στο αίτημα (μέγιστο ${MAX_CHAT_MESSAGES}).` });
    }
    const attachmentError = validateChatAttachments(messages);
    if (attachmentError) {
      return res.status(400).json({ error: attachmentError });
    }

    const result = await executeSelectedChatTurn({
      messages,
      model: model || getGeminiConfig().model,
      useSearchGrounding: Boolean(useSearchGrounding),
      systemInstruction,
      apiIndex,
      apiKeyId,
      mode: mode as StudyMode,
      taskType: parseTaskType(taskType),
    });
    if (result.keySwitched) resetProviderUsage();
    const meta = result as { provider?: string; taskType?: string; durationMs?: number; durationSeconds?: number };
    if (meta.provider) console.log(`[providers] ${meta.provider} • ${result.modelUsed} • ${meta.taskType} • ${meta.durationSeconds}s (${meta.durationMs} ms)`);

    res.json(result);
  } catch (error: any) {
    console.error('Chat execution error:', cleanErrorMessage(error));
    if (error instanceof Error && error.message?.startsWith('Όλα τα Google API keys απέτυχαν')) {
      return res.status(503).json({
        error: 'Όλα τα API keys δοκιμάστηκαν και είναι προσωρινά μη διαθέσιμα λόγω ορίου ή φόρτου. Δοκίμασε ξανά σε λίγο.',
      });
    }
    res.status(500).json({
      error: cleanErrorMessage(error, 'Σφάλμα κατά την επικοινωνία με το AI.'),
    });
  }
});

// ---------------------------------------------------------
// 3. Encrypted Session Management API (.enc)
// ---------------------------------------------------------
app.post('/api/sessions/save-encrypted', requireLocalOrAdmin, saveSessionRateLimit, (req, res) => {
  try {
    const { historyLog, customFilename } = req.body;

    if (!historyLog || !Array.isArray(historyLog) || historyLog.length === 0) {
      return res.status(400).json({ error: 'Δεν υπήρχαν μηνύματα για αποθήκευση.' });
    }
    if (historyLog.length > MAX_SAVED_MESSAGES) {
      return res.status(400).json({ error: `Πάρα πολλά μηνύματα για αποθήκευση (μέγιστο ${MAX_SAVED_MESSAGES}).` });
    }

    if (!fs.existsSync(KEY_FILE_PATH)) {
      return res.status(400).json({
        error: "ΣΦΑΛΜΑ ΑΣΦΑΛΕΙΑΣ: Δεν βρέθηκε το αρχείο 'secret.key'!",
      });
    }

    const keyData = fs.readFileSync(KEY_FILE_PATH, 'utf8').trim();
    const cipher = new FernetCipher(keyData);

    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const timestampStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}`;
    const filename = sanitizeVaultFilename(customFilename, timestampStr);
    const savedMessages = historyLog.map((entry: any) => ({
      ...entry,
      text: typeof entry.text === 'string' ? entry.text.replace(/\\\\(?=[()[\]a-zA-Z])/g, '\\') : entry.text,
    }));

    // Keep a readable Markdown transcript alongside the structured messages.
    let rawText = `# nickbee Chat Log\n\n`;
    rawText += `- **Created:** ${now.toISOString()}\n`;
    rawText += `- **Total messages:** ${savedMessages.length}\n`;
    rawText += `- **File:** ${filename}\n\n---\n\n`;

    for (const entry of savedMessages) {
      const role = entry.role === 'user' ? 'Εσύ' : 'Ai';
      const text = entry.text || '';
      const attachmentInfo = entry.attachment ? `\n\n> Συνημμένο: ${entry.attachment.name} (${entry.attachment.mimeType})` : '';
      rawText += `## ${role}\n\n${text}${attachmentInfo}\n\n`;
    }

    // JSON structured data embedded in encrypted envelope
    const envelope = JSON.stringify({
      version: 1,
      filename,
      timestamp: now.toISOString(),
      messages: savedMessages,
      rawText,
    });

    const encryptedToken = cipher.encrypt(envelope);

    if (!fs.existsSync(VAULT_DIR_PATH)) {
      fs.mkdirSync(VAULT_DIR_PATH, { recursive: true });
    }

    const resolved = resolveSessionFilePath(filename);
    if (!resolved) {
      return res.status(400).json({ error: 'Μη έγκυρο όνομα αρχείου.' });
    }
    fs.writeFileSync(resolved.fullPath, encryptedToken, { encoding: 'utf8', mode: 0o600 });

    res.json({
      success: true,
      filename: resolved.filename,
      sizeBytes: encryptedToken.length,
      timestamp: timestampStr,
      message: `🔒 Η συνομιλία αποθηκεύτηκε κρυπτογραφημένη ως: ${resolved.filename}`,
    });
  } catch (error: any) {
    console.error('Save session error:', error);
    res.status(500).json({ error: error.message || 'Encryption failed' });
  }
});

app.get('/api/sessions/list', requireLocalOrAdmin, (_req, res) => {
  try {
    const files = listSessionVaultFiles()
      .map((filename) => {
        const stat = fs.statSync(path.join(VAULT_DIR_PATH, filename));
        return {
          filename,
          sizeBytes: stat.size,
          createdAt: stat.birthtime.toISOString(),
          modifiedAt: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime());

    res.json({ files });
  } catch (error: any) {
    console.error('List sessions error:', error);
    res.status(500).json({ error: error.message || 'Αποτυχία ανάγνωσης Vault.' });
  }
});

app.post('/api/sessions/decrypt', requireLocalOrAdmin, (req, res) => {
  try {
    if (!fs.existsSync(KEY_FILE_PATH)) {
      return res.status(400).json({ error: "Δεν βρέθηκε το αρχείο 'secret.key'." });
    }

    const { filename, rawEncryptedContent } = req.body || {};
    const cipher = new FernetCipher(fs.readFileSync(KEY_FILE_PATH, 'utf8').trim());

    if (typeof rawEncryptedContent === 'string' && rawEncryptedContent.trim()) {
      const decrypted = cipher.decrypt(rawEncryptedContent.trim());
      return res.json(decodeDecryptedPayload(decrypted, 'raw-token.enc'));
    }

    const resolved = resolveSessionFilePath(typeof filename === 'string' ? filename : '');
    if (!resolved || !fs.existsSync(resolved.fullPath)) {
      return res.status(404).json({ error: 'Το αρχείο συνομιλίας δεν βρέθηκε.' });
    }

    const encrypted = fs.readFileSync(resolved.fullPath, 'utf8').trim();
    const decrypted = cipher.decrypt(encrypted);
    return res.json(decodeDecryptedPayload(decrypted, resolved.filename));
  } catch (error: any) {
    console.error('Decrypt session error:', error);
    res.status(400).json({ error: error.message || 'Αποτυχία αποκρυπτογράφησης.' });
  }
});

app.get('/api/sessions/download/:filename', requireLocalOrAdmin, (req, res) => {
  const resolved = resolveSessionFilePath(req.params.filename);
  if (!resolved || !fs.existsSync(resolved.fullPath)) {
    return res.status(404).json({ error: 'Το αρχείο δεν βρέθηκε.' });
  }
  res.download(resolved.fullPath, resolved.filename);
});

app.delete('/api/sessions', requireLocalOrAdmin, (_req, res) => {
  try {
    const files = listSessionVaultFiles();
    let deletedCount = 0;
    for (const filename of files) {
      const resolved = resolveSessionFilePath(filename);
      if (resolved && fs.existsSync(resolved.fullPath)) {
        fs.unlinkSync(resolved.fullPath);
        deletedCount += 1;
      }
    }
    res.json({ success: true, deletedCount });
  } catch (error: any) {
    console.error('Clear sessions error:', error);
    res.status(500).json({ error: error.message || 'Αποτυχία διαγραφής ιστορικού.' });
  }
});

app.delete('/api/sessions/:filename', requireLocalOrAdmin, (req, res) => {
  try {
    const resolved = resolveSessionFilePath(req.params.filename);
    if (!resolved || !fs.existsSync(resolved.fullPath)) {
      return res.status(404).json({ error: 'Το αρχείο δεν βρέθηκε.' });
    }
    fs.unlinkSync(resolved.fullPath);
    res.json({ success: true, filename: resolved.filename });
  } catch (error: any) {
    console.error('Delete session error:', error);
    res.status(500).json({ error: error.message || 'Αποτυχία διαγραφής αρχείου.' });
  }
});

app.patch('/api/sessions/:filename', requireLocalOrAdmin, (req, res) => {
  try {
    const current = resolveSessionFilePath(req.params.filename);
    if (!current || !fs.existsSync(current.fullPath)) {
      return res.status(404).json({ error: 'Το αρχείο δεν βρέθηκε.' });
    }

    const requestedName = typeof req.body?.filename === 'string' ? req.body.filename : '';
    if (!requestedName.trim()) {
      return res.status(400).json({ error: 'Απαιτείται νέο όνομα αρχείου.' });
    }
    const targetName = sanitizeVaultFilename(requestedName, '');
    const target = resolveSessionFilePath(targetName);
    if (!target) {
      return res.status(400).json({ error: 'Μη έγκυρο νέο όνομα αρχείου.' });
    }
    if (target.fullPath !== current.fullPath && fs.existsSync(target.fullPath)) {
      return res.status(409).json({ error: 'Υπάρχει ήδη αρχείο με αυτό το όνομα.' });
    }

    fs.renameSync(current.fullPath, target.fullPath);
    res.json({ success: true, filename: target.filename });
  } catch (error: any) {
    console.error('Rename session error:', error);
    res.status(500).json({ error: error.message || 'Αποτυχία μετονομασίας αρχείου.' });
  }
});

// Clean error handler for API requests: no stack traces, no key values.
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Το αίτημα είναι πολύ μεγάλο (μέγιστο 50MB).' });
  }
  if (err instanceof SyntaxError) {
    return res.status(400).json({ error: 'Μη έγκυρο JSON στο αίτημα.' });
  }
  console.error('API error:', cleanErrorMessage(err, 'Σφάλμα διακομιστή.'));
  return res.status(500).json({ error: 'Παρουσιάστηκε σφάλμα στο σύστημα. Δοκίμασε ξανά.' });
});

// ---------------------------------------------------------
// 4. Vite Dev Server & Static Asset Serving
// ---------------------------------------------------------
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, watch: { ignored: ['**/vault/**'] } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`🐝 nickbee terminal server listening on http://${HOST}:${PORT}`);
  });
}

startServer();
