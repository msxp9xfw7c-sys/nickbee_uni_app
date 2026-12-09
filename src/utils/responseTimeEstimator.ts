import type { StudyMode } from '../types';

const STORAGE_KEY = 'nickbee-response-times-v1';
const MAX_SAMPLES = 250;
const MIN_RELIABLE_SAMPLES = 5;
const MAX_COEFFICIENT_OF_VARIATION = 0.35;

type RequestSize = 'short' | 'medium' | 'long';

interface ResponseTimeSample {
  model: string;
  mode: StudyMode | 'interactive_board';
  size: RequestSize;
  durationMs: number;
}

function getRequestSize(text: string, attachmentCount: number): RequestSize {
  const approximateLength = text.length + Math.max(0, attachmentCount) * 500;
  if (approximateLength <= 180) return 'short';
  if (approximateLength <= 1000) return 'medium';
  return 'long';
}

function readSamples(): ResponseTimeSample[] {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ResponseTimeSample =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof item.model === 'string' &&
      typeof item.mode === 'string' &&
      ['short', 'medium', 'long'].includes(item.size) &&
      typeof item.durationMs === 'number' &&
      Number.isFinite(item.durationMs) &&
      item.durationMs > 0
    );
  } catch {
    return [];
  }
}

export function recordResponseTime(
  model: string,
  mode: StudyMode | 'interactive_board',
  text: string,
  attachmentCount: number,
  durationMs: number,
): void {
  if (!model || !Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 10 * 60 * 1000) return;
  try {
    const samples = readSamples();
    samples.push({ model, mode, size: getRequestSize(text, attachmentCount), durationMs });
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(samples.slice(-MAX_SAMPLES)));
  } catch {
    return;
  }
}

export function getReliableResponseEstimate(
  model: string,
  mode: StudyMode | 'interactive_board',
  text: string,
  attachmentCount: number,
): number | null {
  if (!model) return null;
  const relevant = readSamples()
    .filter((sample) =>
      sample.model === model &&
      sample.mode === mode &&
      sample.size === getRequestSize(text, attachmentCount)
    )
    .slice(-10);
  if (relevant.length < MIN_RELIABLE_SAMPLES) return null;

  const durations = relevant.map((sample) => sample.durationMs);
  const mean = durations.reduce((total, duration) => total + duration, 0) / durations.length;
  const variance = durations.reduce((total, duration) => total + (duration - mean) ** 2, 0) / durations.length;
  const coefficientOfVariation = Math.sqrt(variance) / mean;
  if (!Number.isFinite(coefficientOfVariation) || coefficientOfVariation > MAX_COEFFICIENT_OF_VARIATION) return null;

  return mean / 1000;
}
