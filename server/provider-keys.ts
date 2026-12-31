import crypto from 'crypto';
import { isSecureVaultUnlocked, readSecureVault, writeSecureVault } from './secure-vault';
import { getEnv } from './env';

export type ProviderKeyName = 'openrouter' | 'nvidia' | 'nvidiaFast' | 'secondary';

// Each stored key has the same name as the env variable it replaces.
export const PROVIDER_KEY_ENV: Record<ProviderKeyName, string> = {
  openrouter: 'OPENROUTER_API_KEY',
  nvidia: 'NVIDIA_API_KEY',
  nvidiaFast: 'NVIDIA_FAST_API_KEY',
  secondary: 'SECONDARY_FALLBACK_KEY',
};

function isProviderKeyName(value: unknown): value is ProviderKeyName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PROVIDER_KEY_ENV, value);
}

function readStored(): Partial<Record<ProviderKeyName, string>> {
  const stored = readSecureVault().providerKeys;
  const result: Partial<Record<ProviderKeyName, string>> = {};
  for (const name of Object.keys(PROVIDER_KEY_ENV) as ProviderKeyName[]) {
    const value = stored[name];
    if (typeof value === 'string' && value.trim()) result[name] = value.trim();
  }
  return result;
}

function writeStored(keys: Partial<Record<ProviderKeyName, string>>) {
  const data = readSecureVault();
  const providerKeys: Record<string, string> = {};
  for (const name of Object.keys(PROVIDER_KEY_ENV) as ProviderKeyName[]) {
    const value = keys[name];
    if (typeof value === 'string' && value.trim()) providerKeys[name] = value.trim();
  }
  writeSecureVault({ ...data, providerKeys });
}

// A key from .env wins. A key saved in the app (encrypted in vault/) is used when .env has none.
export function getProviderKey(name: ProviderKeyName): string {
  const fromEnv = getEnv(PROVIDER_KEY_ENV[name]);
  if (fromEnv) return fromEnv;
  return readStored()[name] || '';
}

export function getProviderKeyInfo() {
  const stored = readStored();
  return (Object.keys(PROVIDER_KEY_ENV) as ProviderKeyName[]).map((name) => {
    const envValue = getEnv(PROVIDER_KEY_ENV[name]);
    const vaultValue = stored[name] || '';
    const key = envValue || vaultValue;
    return {
      name,
      envVar: PROVIDER_KEY_ENV[name],
      configured: Boolean(key),
      source: envValue ? 'env' : vaultValue ? 'vault' : 'none',
      // Never send the full key to the browser.
      masked: key ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '',
      fingerprint: key ? crypto.createHash('sha256').update(key).digest('hex').slice(0, 8) : '',
    };
  });
}

export function setProviderKeyInfo(rawName: unknown, rawKey: unknown) {
  if (!isProviderKeyName(rawName)) throw new Error('Μη έγκυρο όνομα provider.');
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) throw new Error('Το κλειδί είναι υποχρεωτικό.');
  if (key.length > 500 || /\s/.test(key)) throw new Error('Μη έγκυρο κλειδί.');
  if (!isSecureVaultUnlocked()) throw new Error('Το Vault είναι κλειδωμένο. Βάλε τον κωδικό Vault πρώτα.');
  const stored = readStored();
  stored[rawName] = key;
  writeStored(stored);
  return getProviderKeyInfo();
}

export function clearProviderKeyInfo(rawName: unknown) {
  if (!isProviderKeyName(rawName)) throw new Error('Μη έγκυρο όνομα provider.');
  if (!isSecureVaultUnlocked()) throw new Error('Το Vault είναι κλειδωμένο. Βάλε τον κωδικό Vault πρώτα.');
  const stored = readStored();
  delete stored[rawName];
  writeStored(stored);
  return getProviderKeyInfo();
}
