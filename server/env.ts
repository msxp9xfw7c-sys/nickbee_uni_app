import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

// Files we accept, in priority order. A plain "env" file is a common naming mistake.
const ENV_FILE_NAMES = ['.env', '.env.local', '.env.txt', 'env', 'env.txt'];
// Variables the app reads from the environment. Used for the status summary only.
const TRACKED_KEYS = [
  'OPENROUTER_API_KEY',
  'NVIDIA_API_KEY',
  'NVIDIA_FAST_API_KEY',
  'SECONDARY_FALLBACK_KEY',
  'GEMINI_API_KEY',
  'GEMINI_API_KEYS',
  'GEMINI_MODEL',
  'GEMINI_KEY_1',
  'GEMINI_KEY_2',
  'GEMINI_KEY_3',
  'GEMINI_KEY_4',
  'GEMINI_KEY_5',
  'GEMINI_KEY_6',
  'GEMINI_KEY_7',
  'GEMINI_KEY_8',
  'ADMIN_API_TOKEN',
];

type EnvDiagnostics = {
  loadedFiles: string[];
  foundConfigFiles: string[];
  searchedDirs: string[];
  keys: Record<string, boolean>;
  cwd: string;
};

let diagnostics: EnvDiagnostics | null = null;
let loaded = false;

function projectDirs(): string[] {
  const dirs: string[] = [];
  const add = (dir: string | undefined) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    if (!dirs.includes(resolved)) dirs.push(resolved);
  };
  add(process.cwd());
  // In dev (tsx server.ts) argv[1] is the server script. In production the bundle sits in dist/.
  add(path.dirname(process.argv[1] || ''));
  const moduleDir = typeof __dirname === 'string' ? __dirname : '';
  if (moduleDir) {
    add(moduleDir);
    add(path.resolve(moduleDir, '..'));
  }
  return dirs;
}

function cleanValue(raw: string): string {
  let value = raw.trim();
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function assign(key: string, rawValue: string) {
  const name = key.trim();
  if (!name) return;
  const value = cleanValue(rawValue);
  // An empty line in .env must not erase a real value from the shell.
  if (!value) return;
  const upper = name.toUpperCase();
  if (!(process.env[name] || '').trim()) process.env[name] = value;
  if (!(process.env[upper] || '').trim()) process.env[upper] = value;
}

// Loads .env from the app folder, not only the current working directory.
// Real values never reach logs or the status endpoint.
export function loadEnv(): EnvDiagnostics {
  if (loaded && diagnostics) return diagnostics;

  const dirs = projectDirs();
  const loadedFiles: string[] = [];
  const foundConfigFiles: string[] = [];
  const seen = new Set<string>();

  for (const dir of dirs) {
    for (const name of ENV_FILE_NAMES) {
      const file = path.join(dir, name);
      if (seen.has(file)) continue;
      seen.add(file);
      let content: string;
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > 1_000_000) continue;
        content = fs.readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      foundConfigFiles.push(file);
      if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);
      const parsed = dotenv.parse(content);
      const entries = Object.entries(parsed);
      if (entries.length === 0) continue;
      for (const [key, value] of entries) assign(key, value);
      loadedFiles.push(file);
    }
  }

  const keys: Record<string, boolean> = {};
  for (const name of TRACKED_KEYS) keys[name] = Boolean((getEnv(name) || '').trim());

  diagnostics = {
    loadedFiles,
    foundConfigFiles,
    searchedDirs: dirs,
    keys,
    cwd: process.cwd(),
  };
  loaded = true;

  const providerKeysReady = ['OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'NVIDIA_FAST_API_KEY', 'SECONDARY_FALLBACK_KEY', 'GEMINI_API_KEY', 'GEMINI_API_KEYS']
    .some((name) => keys[name]);
  if (loadedFiles.length > 0) {
    console.log(`[env] loaded ${loadedFiles.join(', ')}`);
  } else {
    console.log(`[env] no .env file found. Searched: ${dirs.join(', ')}`);
  }
  console.log(`[env] provider keys: ${providerKeysReady ? 'found' : 'missing'} (checked without values)`);
  return diagnostics;
}

// Reads one variable with a small tolerance: trims spaces and ignores key case.
export function getEnv(name: string, fallback = ''): string {
  const exact = (process.env[name] || '').trim();
  if (exact) return exact;
  const upper = (process.env[name.toUpperCase()] || '').trim();
  if (upper) return upper;
  const lowerKey = name.toLowerCase();
  for (const key of Object.keys(process.env)) {
    if (key.trim().toLowerCase() === lowerKey) {
      const value = (process.env[key] || '').trim();
      if (value) return value;
    }
  }
  return fallback;
}

export function getEnvDiagnostics(): EnvDiagnostics {
  return loadEnv();
}
