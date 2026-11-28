import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Moon, Pause, Play, RotateCcw, Sun, Volume2, WandSparkles } from 'lucide-react';
import MarkdownContent from '../lib/MarkdownContent';
import type { AppTheme, StudyMode } from '../types';

type WhiteboardShape =
  | { type: 'line'; x1: number; y1: number; x2: number; y2: number; color: string }
  | { type: 'rect'; x: number; y: number; width: number; height: number; color: string }
  | { type: 'circle'; cx: number; cy: number; r: number; color: string }
  | { type: 'text'; x: number; y: number; text: string; color: string };

export interface WhiteboardStep {
  title: string;
  explanation: string;
  diagram?: { width: number; height: number; shapes: WhiteboardShape[] };
}

export interface WhiteboardData {
  title: string;
  steps: WhiteboardStep[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const boundedNumber = (value: unknown, min: number, max: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
const safeColor = (value: unknown): string =>
  typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value : '#fbbf24';

function parseShape(value: unknown): WhiteboardShape | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null;
  const color = safeColor(value.color);
  if (value.type === 'line') {
    const x1 = boundedNumber(value.x1, 0, 400);
    const y1 = boundedNumber(value.y1, 0, 400);
    const x2 = boundedNumber(value.x2, 0, 400);
    const y2 = boundedNumber(value.y2, 0, 400);
    return x1 !== null && y1 !== null && x2 !== null && y2 !== null ? { type: 'line', x1, y1, x2, y2, color } : null;
  }
  if (value.type === 'rect') {
    const x = boundedNumber(value.x, 0, 400);
    const y = boundedNumber(value.y, 0, 400);
    const width = boundedNumber(value.width, 1, 400);
    const height = boundedNumber(value.height, 1, 400);
    return x !== null && y !== null && width !== null && height !== null && x + width <= 400 && y + height <= 400
      ? { type: 'rect', x, y, width, height, color }
      : null;
  }
  if (value.type === 'circle') {
    const cx = boundedNumber(value.cx, 0, 400);
    const cy = boundedNumber(value.cy, 0, 400);
    const r = boundedNumber(value.r, 1, 200);
    return cx !== null && cy !== null && r !== null && cx - r >= 0 && cy - r >= 0 && cx + r <= 400 && cy + r <= 400
      ? { type: 'circle', cx, cy, r, color }
      : null;
  }
  if (value.type === 'text') {
    const x = boundedNumber(value.x, 0, 400);
    const y = boundedNumber(value.y, 0, 400);
    return x !== null && y !== null && typeof value.text === 'string'
      ? { type: 'text', x, y, text: value.text.replace(/[\u0000-\u001f]/g, '').slice(0, 100), color }
      : null;
  }
  return null;
}

export function parseWhiteboardBlock(text: string): { cleanedText: string; board: WhiteboardData | null } {
  const match = text.match(/```whiteboard\s*([\s\S]*?)```/i);
  if (!match) return { cleanedText: text, board: null };
  try {
    const parsed: unknown = JSON.parse(match[1]);
    if (!isRecord(parsed) || !Array.isArray(parsed.steps) || parsed.steps.length < 1 || parsed.steps.length > 30) {
      return { cleanedText: text.replace(match[0], '').trim(), board: null };
    }
    const steps = parsed.steps.flatMap((step): WhiteboardStep[] => {
      if (!isRecord(step) || typeof step.title !== 'string' || typeof step.explanation !== 'string') return [];
      let diagram: WhiteboardStep['diagram'];
      if (isRecord(step.diagram) && Array.isArray(step.diagram.shapes)) {
        const width = boundedNumber(step.diagram.width, 100, 400);
        const height = boundedNumber(step.diagram.height, 100, 400);
        const shapes = step.diagram.shapes.slice(0, 20).flatMap((shape) => {
          const safeShape = parseShape(shape);
          return safeShape ? [safeShape] : [];
        });
        if (width !== null && height !== null && shapes.length) diagram = { width, height, shapes };
      }
      return [{
        title: step.title.slice(0, 180),
        explanation: step.explanation.slice(0, 6000),
        ...(diagram ? { diagram } : {}),
      }];
    });
    const board = steps.length
      ? { title: typeof parsed.title === 'string' ? parsed.title.slice(0, 180) : 'Λύση βήμα-βήμα', steps }
      : null;
    return { cleanedText: text.replace(match[0], '').trim(), board };
  } catch {
    return { cleanedText: text.replace(match[0], '').trim(), board: null };
  }
}

interface WhiteboardStepsProps {
  board: WhiteboardData;
  currentTheme: AppTheme;
  lang: 'el' | 'en';
  onAskSimpler: (prompt: string, mode: StudyMode) => void;
}

export const WhiteboardSteps: React.FC<WhiteboardStepsProps> = ({ board, currentTheme, lang, onAskSimpler }) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLightBoard, setIsLightBoard] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const step = board.steps[stepIndex];

  useEffect(() => {
    if (!isPlaying) return undefined;
    const timer = window.setTimeout(() => {
      if (stepIndex >= board.steps.length - 1) {
        setIsPlaying(false);
      } else {
        setStepIndex((index) => index + 1);
      }
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [board.steps.length, isPlaying, stepIndex]);

  const saveBoard = () => {
    try {
      localStorage.setItem(`nickbee-board:${board.title}`, JSON.stringify(board));
      setSaveMessage(lang === 'el' ? 'Αποθηκεύτηκε σε αυτή τη συσκευή' : 'Saved on this device');
    } catch (error) {
      console.error('Could not save whiteboard locally:', error);
      setSaveMessage(lang === 'el' ? 'Αποτυχία αποθήκευσης' : 'Could not save');
    }
    window.setTimeout(() => setSaveMessage(''), 2500);
  };

  const exportBoard = () => {
    const content = `# ${board.title}\n\n${board.steps.map((item, index) => `## ${index + 1}. ${item.title}\n\n${item.explanation}`).join('\n\n')}`;
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${board.title.replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || 'whiteboard'}.md`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const changeStep = (nextStep: number) => {
    setIsPlaying(false);
    setStepIndex(Math.max(0, Math.min(board.steps.length - 1, nextStep)));
  };

  const repeatStep = () => {
    const spoken = `${step.title}. ${step.explanation.replace(/[`*_#$]/g, ' ').replace(/\s+/g, ' ').slice(0, 1500)}`;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(spoken));
    }
  };

  return (
    <section className={`space-y-4 rounded-2xl border p-4 shadow-lg transition-colors ${isLightBoard ? 'border-slate-300 bg-white text-slate-900' : 'border-emerald-400/20 bg-slate-950/60 text-slate-100'}`} aria-label={board.title}>
      <style>{'@keyframes whiteboard-write { from { opacity: 0; clip-path: inset(0 100% 0 0); } to { opacity: 1; clip-path: inset(0 0 0 0); } }'}</style>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h4 className={`text-sm font-bold ${isLightBoard ? 'text-emerald-800' : 'text-emerald-200'}`}>{board.title}</h4>
        <div className="flex items-center gap-3">
          <span className={`text-xs tabular-nums ${isLightBoard ? 'text-slate-600' : 'text-slate-400'}`} aria-live="polite">
            {lang === 'el' ? `Βήμα ${stepIndex + 1} από ${board.steps.length}` : `Step ${stepIndex + 1} of ${board.steps.length}`}
          </span>
          <button type="button" onClick={() => setIsLightBoard((light) => !light)} className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs ${isLightBoard ? 'border-slate-300 text-slate-700 hover:bg-slate-100' : 'border-white/10 text-slate-300 hover:bg-white/10'}`}>
            {isLightBoard ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
            {isLightBoard ? (lang === 'el' ? 'Σκούρος' : 'Dark') : (lang === 'el' ? 'Φωτεινός' : 'Light')}
          </button>
        </div>
      </header>
      <article key={stepIndex} className={`min-h-32 space-y-3 rounded-xl border p-3 sm:p-4 ${isLightBoard ? 'border-slate-300 bg-slate-50' : 'border-white/10 bg-black/20'}`}>
        <h5 className={`font-bold ${isLightBoard ? 'text-amber-800' : 'text-amber-200'}`}>{step.title}</h5>
        <div className={`markdown-body text-sm leading-7 ${isLightBoard ? 'text-slate-900' : 'text-slate-100'}`} style={{ animation: 'whiteboard-write 900ms steps(24, end) both' }}><MarkdownContent>{step.explanation}</MarkdownContent></div>
        {step.diagram && (
          <div className={`overflow-x-auto rounded-lg border p-2 ${isLightBoard ? 'border-slate-300 bg-white' : 'border-white/10 bg-slate-900/70'}`}>
            <svg
              role="img"
              aria-label={lang === 'el' ? `Διάγραμμα για το ${step.title}` : `Diagram for ${step.title}`}
              viewBox="0 0 400 400"
              width={step.diagram.width}
              height={step.diagram.height}
              className="mx-auto max-w-full"
            >
              {step.diagram.shapes.map((shape, index) => {
                if (shape.type === 'line') return <line key={index} x1={shape.x1} y1={shape.y1} x2={shape.x2} y2={shape.y2} stroke={shape.color} strokeWidth="3" />;
                if (shape.type === 'rect') return <rect key={index} x={shape.x} y={shape.y} width={shape.width} height={shape.height} fill={`${shape.color}22`} stroke={shape.color} strokeWidth="2" rx="4" />;
                if (shape.type === 'circle') return <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} fill={`${shape.color}22`} stroke={shape.color} strokeWidth="2" />;
                return <text key={index} x={shape.x} y={shape.y} fill={shape.color} fontSize="14">{shape.text}</text>;
              })}
            </svg>
          </div>
        )}
      </article>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          <button type="button" onClick={() => changeStep(stepIndex - 1)} disabled={stepIndex === 0} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-2 text-xs disabled:opacity-40 ${isLightBoard ? 'border-slate-300 text-slate-700 hover:border-emerald-500' : 'border-white/10 text-slate-200 hover:border-emerald-300/50'}`}>
            <ChevronLeft className="h-4 w-4" />{lang === 'el' ? 'Προηγούμενο' : 'Previous'}
          </button>
          <button type="button" onClick={() => changeStep(stepIndex + 1)} disabled={stepIndex === board.steps.length - 1} className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-bold disabled:opacity-40 ${currentTheme.classes.btnPrimary}`}>
            {lang === 'el' ? 'Επόμενο βήμα' : 'Next step'}<ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setIsPlaying((playing) => !playing)} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-2 text-xs ${isLightBoard ? 'border-slate-300 text-slate-700' : 'border-white/10 text-slate-300'}`}>
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}{isPlaying ? (lang === 'el' ? 'Παύση' : 'Pause') : (lang === 'el' ? 'Παρουσίαση βημάτων' : 'Play steps')}
          </button>
          <button type="button" onClick={() => { setStepIndex(0); setIsPlaying(true); }} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-2 text-xs ${isLightBoard ? 'border-slate-300 text-slate-700 hover:bg-slate-100' : 'border-white/10 text-slate-300 hover:text-white'}`}>
            <RotateCcw className="h-3.5 w-3.5" />{lang === 'el' ? 'Επανάληψη σχεδίασης' : 'Replay drawing'}
          </button>
          <button type="button" onClick={saveBoard} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-2 text-xs ${isLightBoard ? 'border-slate-300 text-slate-700' : 'border-white/10 text-slate-300'}`}>
            {saveMessage || (lang === 'el' ? 'Αποθήκευση πίνακα' : 'Save board')}
          </button>
          <button type="button" onClick={exportBoard} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-2 text-xs ${isLightBoard ? 'border-slate-300 text-slate-700' : 'border-white/10 text-slate-300'}`}>
            <Download className="h-3.5 w-3.5" />{lang === 'el' ? 'Εξαγωγή' : 'Export'}
          </button>
          <button type="button" onClick={repeatStep} className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-2 text-xs ${isLightBoard ? 'border-slate-300 text-slate-700' : 'border-white/10 text-slate-300 hover:text-white'}`}>
            <Volume2 className="h-3.5 w-3.5" />{lang === 'el' ? 'Επανάληψη' : 'Repeat'}
          </button>
          <button type="button" onClick={() => onAskSimpler(`${lang === 'el' ? 'Εξήγησε πιο απλά, με μικρά βήματα, το βήμα' : 'Explain this step more simply in small steps'} «${step.title}»: ${step.explanation}`, 'whiteboard')} className={`inline-flex items-center gap-1 rounded-lg border border-emerald-400/20 px-2.5 py-2 text-xs ${isLightBoard ? 'text-emerald-800 hover:bg-emerald-50' : 'text-emerald-200 hover:bg-emerald-400/10'}`}>
            <WandSparkles className="h-3.5 w-3.5" />{lang === 'el' ? 'Πιο απλά' : 'Simpler'}
          </button>
        </div>
      </div>
      <span className="sr-only" aria-live="polite">{saveMessage}</span>
    </section>
  );
};
