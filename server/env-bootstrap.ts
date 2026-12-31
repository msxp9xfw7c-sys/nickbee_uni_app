import { loadEnv } from './env';

// Imported first in server.ts so every module sees the .env values at load time.
loadEnv();
