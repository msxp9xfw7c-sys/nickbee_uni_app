import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { FernetCipher, KEY_FILE_PATH, VAULT_DIR_PATH } from './fernet';

// Secrets (provider keys and Google keys) are encrypted with a key derived from
// a passphrase the user types. The passphrase is never written to disk and the
// derived key stays only in server memory while the vault is unlocked.
const SECRETS_FILE = path.join(VAULT_DIR_PATH, 'secrets.enc');
const LEGACY_PROVIDER_FILE = path.join(VAULT_DIR_PATH, 'provider-keys.enc');
const LEGACY_GEMINI_FILE = path.join(VAULT_DIR_PATH, 'gemini-keys.enc');
const SCRYPT_PARAMS = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const KEY_LENGTH = 32;

export type SecureVaultData = {
  providerKeys: Record<string, string>;
  geminiKeys: unknown[];
};

type StoredFile = {
  v: number;
  kdf: string;
  N: number;
  r: number;
  p: number;
  salt: string;
  iv: string;
  tag: string;
  data: string;
};

let unlockedKey: Buffer | null = null;
let unlockedSalt: Buffer | null = null;
let cache: SecureVaultData | null = null;

function emptyData(): SecureVaultData {
  return { providerKeys: {}, geminiKeys: [] };
}

function normalizeData(raw: any): SecureVaultData {
  const providerKeys: Record<string, string> = {};
  if (raw?.providerKeys && typeof raw.providerKeys === 'object') {
    for (const [name, value] of Object.entries(raw.providerKeys)) {
      if (typeof value === 'string' && value.trim()) providerKeys[name] = value.trim();
    }
  }
  const geminiKeys = Array.isArray(raw?.geminiKeys) ? raw.geminiKeys : [];
  return { providerKeys, geminiKeys };
}

function deriveKey(passphrase: string, salt: Buffer, params: { N: number; r: number; p: number }): Buffer {
  return crypto.scryptSync(passphrase.normalize('NFKC'), salt, KEY_LENGTH, { ...params, maxmem: SCRYPT_PARAMS.maxmem });
}

function encryptData(key: Buffer, salt: Buffer, data: SecureVaultData): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(data), 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  const stored: StoredFile = {
    v: 1,
    kdf: 'scrypt',
    ...SCRYPT_PARAMS,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
  return JSON.stringify(stored);
}

function decryptData(passphrase: string, stored: StoredFile): { key: Buffer; salt: Buffer; data: SecureVaultData } {
  if (!stored || stored.v !== 1 || stored.kdf !== 'scrypt' || typeof stored.salt !== 'string') {
    throw new Error('Μη έγκυρο αρχείο Vault.');
  }
  const salt = Buffer.from(stored.salt, 'base64');
  const params = { N: Number(stored.N) || SCRYPT_PARAMS.N, r: Number(stored.r) || SCRYPT_PARAMS.r, p: Number(stored.p) || SCRYPT_PARAMS.p };
  const key = deriveKey(passphrase, salt, params);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(stored.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(stored.data, 'base64')), decipher.final()]).toString('utf8');
    return { key, salt, data: normalizeData(JSON.parse(plain)) };
  } catch {
    key.fill(0);
    throw new Error('Λάθος κωδικός Vault.');
  }
}

function readLegacyFernet(file: string): unknown {
  try {
    if (!fs.existsSync(file) || !fs.existsSync(KEY_FILE_PATH)) return null;
    const cipher = new FernetCipher(fs.readFileSync(KEY_FILE_PATH, 'utf8').trim());
    return JSON.parse(cipher.decrypt(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

function validatePassphrase(raw: unknown): string {
  const passphrase = typeof raw === 'string' ? raw : '';
  if (passphrase.length < 8) throw new Error('Ο κωδικός πρέπει να έχει τουλάχιστον 8 χαρακτήρες.');
  if (passphrase.length > 200) throw new Error('Ο κωδικός είναι πολύ μεγάλος.');
  return passphrase;
}

export function secureVaultExists(): boolean {
  return fs.existsSync(SECRETS_FILE);
}

export function isSecureVaultUnlocked(): boolean {
  return unlockedKey !== null && cache !== null;
}

export function getSecureVaultStatus(): { exists: boolean; unlocked: boolean } {
  return { exists: secureVaultExists(), unlocked: isSecureVaultUnlocked() };
}

// Creates the vault with a new passphrase. Old Fernet-based key files are moved in.
export function setupSecureVault(rawPassphrase: unknown): { exists: boolean; unlocked: boolean } {
  if (secureVaultExists()) throw new Error('Υπάρχει ήδη κωδικός Vault. Ξεκλείδωσέ το.');
  const passphrase = validatePassphrase(rawPassphrase);
  if (!fs.existsSync(VAULT_DIR_PATH)) fs.mkdirSync(VAULT_DIR_PATH, { recursive: true });

  const data = emptyData();
  const legacyProviders = readLegacyFernet(LEGACY_PROVIDER_FILE);
  if (legacyProviders && typeof legacyProviders === 'object') {
    for (const [name, value] of Object.entries(legacyProviders as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) data.providerKeys[name] = value.trim();
    }
  }
  const legacyGemini = readLegacyFernet(LEGACY_GEMINI_FILE);
  if (Array.isArray(legacyGemini)) data.geminiKeys = legacyGemini;

  const salt = crypto.randomBytes(16);
  const key = deriveKey(passphrase, salt, SCRYPT_PARAMS);
  fs.writeFileSync(SECRETS_FILE, encryptData(key, salt, data), { encoding: 'utf8', mode: 0o600 });
  unlockedKey = key;
  unlockedSalt = salt;
  cache = data;

  // The old files are no longer needed after a successful move.
  for (const legacy of [LEGACY_PROVIDER_FILE, LEGACY_GEMINI_FILE]) {
    try {
      if (fs.existsSync(legacy)) fs.unlinkSync(legacy);
    } catch {
      // Keep going even if an old file cannot be removed.
    }
  }
  return getSecureVaultStatus();
}

export function unlockSecureVault(rawPassphrase: unknown): { exists: boolean; unlocked: boolean } {
  if (!secureVaultExists()) throw new Error('Δεν έχει οριστεί ακόμη κωδικός Vault.');
  const passphrase = typeof rawPassphrase === 'string' ? rawPassphrase : '';
  if (!passphrase) throw new Error('Βάλε τον κωδικό Vault.');
  let stored: StoredFile;
  try {
    stored = JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8')) as StoredFile;
  } catch {
    throw new Error('Το αρχείο Vault δεν διαβάζεται.');
  }
  const result = decryptData(passphrase, stored);
  if (unlockedKey) unlockedKey.fill(0);
  unlockedKey = result.key;
  unlockedSalt = result.salt;
  cache = result.data;
  return getSecureVaultStatus();
}

export function lockSecureVault(): { exists: boolean; unlocked: boolean } {
  if (unlockedKey) unlockedKey.fill(0);
  unlockedKey = null;
  unlockedSalt = null;
  cache = null;
  return getSecureVaultStatus();
}

// Returns an empty store while locked. Callers check isSecureVaultUnlocked() before writing.
export function readSecureVault(): SecureVaultData {
  if (!isSecureVaultUnlocked()) return emptyData();
  return normalizeData(JSON.parse(JSON.stringify(cache)));
}

export function writeSecureVault(next: SecureVaultData): void {
  if (!isSecureVaultUnlocked() || !unlockedKey || !unlockedSalt) {
    throw new Error('Το Vault είναι κλειδωμένο. Ξεκλείδωσέ το με τον κωδικό σου πρώτα.');
  }
  const data = normalizeData(next);
  fs.writeFileSync(SECRETS_FILE, encryptData(unlockedKey, unlockedSalt, data), { encoding: 'utf8', mode: 0o600 });
  cache = data;
}
