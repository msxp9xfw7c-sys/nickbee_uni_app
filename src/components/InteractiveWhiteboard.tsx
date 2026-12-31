import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  Lightbulb,
  LocateFixed,
  Maximize2,
  Minimize2,
  Send,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import MarkdownContent from '../lib/MarkdownContent';
import { prepareMarkdown } from '../lib/markdown';
import type { AppTheme } from '../types';
import {
  parseInteractiveWhiteboard,
  type InteractiveWhiteboardData,
  type InteractiveWhiteboardStep,
  type MoleculeAtom,
  type MoleculeBond,
} from '../utils/interactiveWhiteboardParser';

interface InteractiveWhiteboardProps {
  board: InteractiveWhiteboardData;
  currentTheme: AppTheme;
  lang: 'el' | 'en';
  isActive?: boolean;
  onActiveStepChange?: (step: InteractiveWhiteboardStep, index: number) => void;
  onAskInsideBoard?: (prompt: string) => Promise<string>;
  persistKey?: string;
}

type QuizPhase =
  | 'initial'
  | 'exiting-correct'
  | 'exiting-wrong'
  | 'writing-answer'
  | 'retry-quiz'
  | 'retry-tip'
  | 'retry-exiting'
  | 'writing-retry'
  | 'done';

interface QuizWriteState {
  stepIdx: number;
  text: string;
  visible: number;
  active: boolean;
  nextPhase: QuizPhase;
}

interface SavedWhiteboardState {
  signature: string;
  revealedCount: number;
  completed: number[];
  typedCount: number;
  quizPhases: Record<number, QuizPhase>;
  quizAnswers: Record<number, number>;
  retryAnswers: Record<number, number>;
  quizWrite: QuizWriteState | null;
  isFinished: boolean;
}

const SPEED_OPTIONS = [0.6, 1, 1.5] as const;

const ACCENT_PALETTE = [
  { border: 'border-cyan-400/35', bg: 'bg-cyan-950/20', badge: 'bg-cyan-400/20 text-cyan-200 border-cyan-400/40', heading: 'text-cyan-200' },
  { border: 'border-amber-400/35', bg: 'bg-amber-950/20', badge: 'bg-amber-400/20 text-amber-200 border-amber-400/40', heading: 'text-amber-200' },
  { border: 'border-emerald-400/35', bg: 'bg-emerald-950/20', badge: 'bg-emerald-400/20 text-emerald-200 border-emerald-400/40', heading: 'text-emerald-200' },
  { border: 'border-rose-400/35', bg: 'bg-rose-950/20', badge: 'bg-rose-400/20 text-rose-200 border-rose-400/40', heading: 'text-rose-200' },
  { border: 'border-violet-400/35', bg: 'bg-violet-950/20', badge: 'bg-violet-400/20 text-violet-200 border-violet-400/40', heading: 'text-violet-200' },
] as const;

const HIGHLIGHT_STYLES = {
  emerald: 'bg-emerald-400/15 text-emerald-100 border-emerald-400/40',
  sky: 'bg-sky-400/15 text-sky-100 border-sky-400/40',
  amber: 'bg-amber-400/15 text-amber-100 border-amber-400/40',
  rose: 'bg-rose-400/15 text-rose-100 border-rose-400/40',
} as const;

const ANSWER_BADGE_STYLES = [
  'bg-sky-400/20 text-sky-100 border-sky-300/40',
  'bg-emerald-400/20 text-emerald-100 border-emerald-300/40',
  'bg-amber-400/20 text-amber-100 border-amber-300/40',
  'bg-rose-400/20 text-rose-100 border-rose-300/40',
];

function getHighlightBadgeClass(color: unknown): string {
  if (color === 'emerald') return HIGHLIGHT_STYLES.emerald;
  if (color === 'amber') return HIGHLIGHT_STYLES.amber;
  if (color === 'rose') return HIGHLIGHT_STYLES.rose;
  return HIGHLIGHT_STYLES.sky;
}

function cleanBoardText(text: unknown): string {
  if (typeof text !== 'string') return '';
  try {
    const normalizedText = text
      .replace(/\\\\r\\\\n/g, '\n')
      .replace(/\\\\n/g, '\n')
      .replace(/\\\\r/g, '\n')
      .replace(/\\\\t/g, '\t')
      .replace(/\\u0020/g, ' ')
      .replace(/\\u03b1/gi, 'α')
      .replace(/\\u03b2/gi, 'β')
      .replace(/\\u03b3/gi, 'γ')
      .replace(/\\u2260/gi, '≠')
      .replace(/\\\\+n(?=\s|[Α-Ωα-ωA-Za-z])/g, '\n')
      .replace(/\*\*/g, '')
      .replace(/__+/g, '');
    const removableLabel = /^(?:#{1,6}\s*)?(?:ΘΕΜΑ\s*[1-4]|Κεντρική\s+ιδέα|Τύπος\s*\/\s*Κανόνας|Αιτιολόγηση\s+βημάτων)\s*[:：\-–—]?\s*/i;
    const askChatLabel = /^\s*(?:#{1,6}\s*)?ΡΩΤΗΣΕ\s+ΤΟ\s+CHAT\s+ΓΙΑ\s+ΑΥΤΟ\s+ΤΟ\s+ΕΡΓΑΛΕΙΟ\b/i;
    const lines = normalizedText
      .split(/\r?\n/)
      .filter((line) => !askChatLabel.test(line))
      .map((line) => line.replace(removableLabel, '').replace(/^\s*[-*•]\s+/, '').trim())
      .filter((line) => /[\p{L}\p{N}]/u.test(line));
    return [...new Set(lines)].join('\n').trim();
  } catch {
    return '';
  }
}

function isDuplicateNote(boardText: string, noteText: string): boolean {
  const norm = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const b = norm(boardText);
  const n = norm(noteText);
  if (!n || n.length < 3) return true;
  if (b === n || b.includes(n) || n.includes(b)) return true;
  const nWords = n.split(' ').filter((word) => word.length > 2);
  if (nWords.length === 0) return true;
  const bSet = new Set(b.split(' '));
  const overlap = nWords.filter((word) => bSet.has(word)).length / nWords.length;
  return overlap > 0.78;
}

function getStepLabel(step: InteractiveWhiteboardStep, index: number, total: number, lang: 'el' | 'en'): string {
  const explicit = step.label?.replace(/\*\*/g, '').replace(/^\d+[.)]\s*/, '').replace(/[:：-]+$/, '').trim();
  if (explicit && !/^(?:βήμα[- ]βήμα|step)$/i.test(explicit)) return explicit;
  if (step.visual?.type === 'molecule' && step.visual.molecule?.name) return step.visual.molecule.name;
  if (step.visual?.type === 'molecule') return lang === 'el' ? 'Μοριακή Δομή' : 'Structure';
  if (step.visual?.type === 'reaction') return lang === 'el' ? 'Η Αντίδραση' : 'Reaction';
  if (step.visual?.type === 'triangle') return lang === 'el' ? 'Γεωμετρικό Σχήμα' : 'Geometry';
  if (step.visual?.type === 'bars') return lang === 'el' ? 'Αναλογία' : 'Visual Ratio';
  if (index === 0) return lang === 'el' ? 'Βασική Ιδέα' : 'Core Idea';
  if (index === total - 1 && total > 2) return lang === 'el' ? 'Συμπέρασμα' : 'Takeaway';
  // Derive a short unique heading from the step's first meaningful words.
  const firstWords = cleanBoardText(step.board).split(/[\n.!?:]/)[0]?.trim().split(/\s+/).slice(0, 3).join(' ');
  if (firstWords && firstWords.length >= 4 && firstWords.length <= 28) return firstWords;
  return lang === 'el' ? `Σημείο ${index + 1}` : `Point ${index + 1}`;
}

/** Asymmetric Astra-style grid span so colored cards feel lively & varied instead of monotonous. */
function getCardSpanClass(step: InteractiveWhiteboardStep, index: number, total: number): string {
  if (index === 0) return 'md:col-span-12';
  if (step.visual?.type === 'molecule' || step.visual?.type === 'reaction') return 'md:col-span-12';
  if (step.checkQuestion?.question) return 'md:col-span-12';
  if (index === total - 1 && total > 2) return 'md:col-span-12';
  // Alternate 7/5 and 5/7 rhythm for an organic lecture-board look.
  const pairIndex = Math.floor((index - 1) / 2);
  const isLeft = (index - 1) % 2 === 0;
  if (pairIndex % 2 === 0) return isLeft ? 'md:col-span-7' : 'md:col-span-5 md:mt-5';
  return isLeft ? 'md:col-span-5 md:mt-4' : 'md:col-span-7';
}

function getElementColor(element: string, customColor?: string): string {
  if (customColor) return customColor;
  const clean = element.replace(/[\d₀-₉+-]/g, '').trim();
  if (/^O/i.test(clean)) return '#fb7185';
  if (/^N/i.test(clean)) return '#818cf8';
  if (/^(Cl|F|Br|I)/i.test(clean)) return '#34d399';
  if (/^S/i.test(clean)) return '#fbbf24';
  if (/^H$/i.test(clean)) return '#7dd3fc';
  if (/^R/i.test(clean)) return '#fcd34d';
  if (/^C/i.test(clean)) return '#f8fafc';
  return '#a5f3fc';
}

function safePrepareBoardText(text: unknown, fallback: string): string {
  try {
    return prepareMarkdown(cleanBoardText(text) || fallback);
  } catch {
    return fallback;
  }
}

// Smooth character-by-character chunks (keeps $...$ math atomic so KaTeX never flickers).
function tokenizeForHandwriting(text: string): string[] {
  const tokens: string[] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] === '$') {
      const isBlock = text[index + 1] === '$';
      const delimiterLength = isBlock ? 2 : 1;
      const closingIndex = text.indexOf(isBlock ? '$$' : '$', index + delimiterLength);
      if (closingIndex >= 0) {
        const end = closingIndex + delimiterLength;
        tokens.push(text.slice(index, end));
        index = end;
        continue;
      }
    }
    const ch = text[index];
    tokens.push(ch);
    index += 1;
  }
  return tokens;
}

/** Realistic angled pencil SVG cursor with live glowing ink nib */
function ProfessorPencilCursor() {
  return (
    <span className="relative ml-0.5 inline-flex items-end align-baseline" aria-hidden="true">
      <svg
        viewBox="0 0 28 28"
        className="h-6 w-6 -translate-y-0.5 drop-shadow-[0_2px_8px_rgba(251,191,36,0.55)] animate-pencil-write"
      >
        {/* Eraser */}
        <path d="M19.5 3.5L24.5 8.5L22.2 10.8L17.2 5.8Z" fill="#fb7185" stroke="#fecdd3" strokeWidth="0.8" />
        {/* Brass ferrule */}
        <path d="M17.2 5.8L22.2 10.8L20.3 12.7L15.3 7.7Z" fill="#cbd5e1" stroke="#e2e8f0" strokeWidth="0.6" />
        {/* Painted yellow-amber body */}
        <path d="M15.3 7.7L20.3 12.7L9.5 23.5L4.5 18.5Z" fill="#fbbf24" stroke="#92400e" strokeWidth="0.7" />
        <path d="M16.4 8.8L19.1 11.5L8.4 22.3L5.6 19.6Z" fill="#fcd34d" opacity="0.65" />
        {/* Sharpened wood cone */}
        <path d="M4.5 18.5L9.5 23.5L2.2 25.8Z" fill="#fde68a" stroke="#b45309" strokeWidth="0.6" />
        {/* Graphite tip */}
        <path d="M2.2 25.8L4.9 24.9L3.1 23.1Z" fill="#0f172a" />
      </svg>
    </span>
  );
}

class WhiteboardRenderBoundary extends React.Component<
  { children: React.ReactNode; fallback: string },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    return this.state.hasError ? <p className="text-sm text-slate-300">{this.props.fallback}</p> : this.props.children;
  }
}

function MoleculeSketch({
  molecule,
  lang,
}: {
  molecule: { name?: string; formula?: string; atoms: MoleculeAtom[]; bonds: MoleculeBond[] };
  lang: 'el' | 'en';
}) {
  const width = 460;
  const height = 220;
  const px = (x: number) => 24 + (x / 100) * (width - 48);
  const py = (y: number) => 18 + (y / 100) * (height - 54);
  const atomById = new Map(molecule.atoms.map((atom) => [atom.id, atom]));

  return (
    <figure className="space-y-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mx-auto w-full max-w-lg"
        role="img"
        aria-label={molecule.name || molecule.formula || (lang === 'el' ? 'Χημική δομή' : 'Chemical structure')}
      >
        {/* Bonds rendered with animated chalk-draw stroke and true single/double/triple offsets */}
        {molecule.bonds.map((bond, bondIdx) => {
          const a = atomById.get(bond.from);
          const b = atomById.get(bond.to);
          if (!a || !b) return null;
          const x1 = px(a.x);
          const y1 = py(a.y);
          const x2 = px(b.x);
          const y2 = py(b.y);
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len;
          const ny = dx / len;
          const offsets = bond.order === 3 ? [-6, 0, 6] : bond.order === 2 ? [-4.2, 4.2] : [0];
          const stroke = bond.color || (bond.order === 2 ? '#fbbf24' : bond.order === 3 ? '#38bdf8' : '#e2e8f0');

          return (
            <g key={`${bond.from}-${bond.to}-${bondIdx}`}>
              {offsets.map((offset, lineIdx) => (
                <line
                  key={lineIdx}
                  pathLength={1}
                  x1={x1 + nx * offset}
                  y1={y1 + ny * offset}
                  x2={x2 + nx * offset}
                  y2={y2 + ny * offset}
                  stroke={stroke}
                  strokeWidth={bond.order === 1 ? 3.2 : 2.6}
                  strokeLinecap="round"
                  className="chalk-draw"
                  style={{ animationDelay: `${bondIdx * 180 + lineIdx * 70}ms` }}
                />
              ))}
            </g>
          );
        })}

        {/* Atoms with dark backing halo so bonds cleanly stop behind element symbols */}
        {molecule.atoms.map((atom, atomIdx) => {
          const cx = px(atom.x);
          const cy = py(atom.y);
          const color = getElementColor(atom.element, atom.color);
          const text = atom.label || atom.element;
          const pillW = Math.max(32, text.length * 11 + 14);
          return (
            <g
              key={atom.id}
              style={{ animation: `whiteboard-node-in 320ms ease-out ${Math.min(atomIdx * 90, 600)}ms both` }}
            >
              <rect
                x={cx - pillW / 2}
                y={cy - 15}
                width={pillW}
                height={30}
                rx={12}
                fill="#071420"
                stroke={color}
                strokeWidth="2"
                strokeOpacity="0.7"
              />
              <text
                x={cx}
                y={cy + 5}
                textAnchor="middle"
                fill={color}
                fontSize={text.length > 4 ? '12' : '15'}
                fontWeight="800"
                className="font-handwriting"
              >
                {text}
              </text>
            </g>
          );
        })}
      </svg>

      {(molecule.name || molecule.formula) && (
        <figcaption className="font-handwriting flex flex-wrap items-center justify-center gap-2 text-center text-xs sm:text-sm">
          {molecule.name && <span className="font-bold text-amber-200">{molecule.name}</span>}
          {molecule.formula && (
            <span className="rounded-md border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-xs font-bold text-cyan-200">
              {molecule.formula}
            </span>
          )}
        </figcaption>
      )}
    </figure>
  );
}

function ReactionSketch({
  reaction,
  id,
  lang,
}: {
  reaction: {
    reactants: Array<{ formula: string; name?: string; color?: string }>;
    products: Array<{ formula: string; name?: string; color?: string }>;
    condition?: string;
    note?: string;
  };
  id: string;
  lang: 'el' | 'en';
}) {
  return (
    <div className="space-y-2.5 py-1">
      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3">
        {/* Reactants */}
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {reaction.reactants.map((species, idx) => (
            <React.Fragment key={`r-${idx}-${species.formula}`}>
              {idx > 0 && <span className="font-handwriting text-base font-black text-amber-300">+</span>}
              <div
                className="rounded-xl border border-sky-400/40 bg-sky-500/15 px-3 py-2 text-center shadow-sm"
                style={{ animation: `whiteboard-node-in 320ms ease-out ${idx * 110}ms both` }}
              >
                <div className="font-mono text-sm font-black" style={{ color: species.color || '#bae6fd' }}>
                  {species.formula}
                </div>
                {species.name && (
                  <div className="font-handwriting mt-0.5 text-[11px] text-sky-100/80">{species.name}</div>
                )}
              </div>
            </React.Fragment>
          ))}
        </div>

        {/* Animated chalk reaction arrow with condition */}
        <div className="flex min-w-24 flex-col items-center px-1">
          {reaction.condition && (
            <span className="font-handwriting mb-0.5 text-center text-[11px] font-bold text-amber-200">
              {reaction.condition}
            </span>
          )}
          <svg viewBox="0 0 96 20" className="h-5 w-24" role="img" aria-label={lang === 'el' ? 'Βέλος αντίδρασης' : 'Reaction arrow'}>
            <defs>
              <marker id={`rxn-arrow-${id}`} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M1 1L7 4L1 7" fill="none" stroke="#fbbf24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </marker>
            </defs>
            <path
              pathLength={1}
              d="M4 10H88"
              stroke="#fbbf24"
              strokeWidth="3"
              strokeLinecap="round"
              markerEnd={`url(#rxn-arrow-${id})`}
              className="chalk-draw"
              style={{ animationDelay: '220ms' }}
            />
          </svg>
        </div>

        {/* Products */}
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {reaction.products.map((species, idx) => (
            <React.Fragment key={`p-${idx}-${species.formula}`}>
              {idx > 0 && <span className="font-handwriting text-base font-black text-emerald-300">+</span>}
              <div
                className="rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3 py-2 text-center shadow-sm"
                style={{ animation: `whiteboard-node-in 320ms ease-out ${320 + idx * 120}ms both` }}
              >
                <div className="font-mono text-sm font-black" style={{ color: species.color || '#a7f3d0' }}>
                  {species.formula}
                </div>
                {species.name && (
                  <div className="font-handwriting mt-0.5 text-[11px] text-emerald-100/80">{species.name}</div>
                )}
              </div>
            </React.Fragment>
          ))}
        </div>
      </div>

      {reaction.note && (
        <p className="font-handwriting text-center text-xs text-amber-200/90">{reaction.note}</p>
      )}
    </div>
  );
}

function WhiteboardVisual({ step, id, lang }: { step: InteractiveWhiteboardStep; id: string; lang: 'el' | 'en' }) {
  try {
    const visual = step.visual;
    if ((!visual || visual.type === 'none') && !step.diagram) return null;

    if (visual?.type === 'molecule' && visual.molecule) {
      return <MoleculeSketch molecule={visual.molecule} lang={lang} />;
    }

    if (visual?.type === 'reaction' && visual.reaction) {
      return <ReactionSketch reaction={visual.reaction} id={id} lang={lang} />;
    }

    if (visual?.type === 'triangle' && visual.triangle) {
      const triangle = visual.triangle;
      const oppositeColor = triangle.opposite?.color || '#38bdf8';
      const adjacentColor = triangle.adjacent?.color || '#34d399';
      const hypotenuseColor = triangle.hypotenuse?.color || '#fbbf24';
      return (
        <svg viewBox="0 0 460 270" className="mx-auto w-full max-w-md" role="img" aria-label={lang === 'el' ? 'Γεωμετρικό σχήμα' : 'Geometry diagram'}>
          {triangle.contextScene === 'tree-shadow' && (
            <g stroke="#86efac" strokeWidth="3" fill="none">
              <path pathLength={1} d="M25 232H430M48 232V104M15 124L48 82L81 124Z" className="chalk-draw" />
              <circle cx="380" cy="48" r="20" fill="#fbbf24" stroke="none" />
              <path pathLength={1} d="M65 114L300 232" stroke="#fbbf24" strokeDasharray="7 7" />
            </g>
          )}
          {triangle.contextScene === 'ramp' && <path pathLength={1} d="M28 235H420L95 66Z" fill="#0f172a" stroke="#94a3b8" strokeWidth="2" className="chalk-draw" />}
          <path d="M80 48V212H370Z" fill="rgba(15,23,42,.35)" stroke="none" />
          {triangle.rightAngle && <path pathLength={1} d="M80 212V182H110" fill="none" stroke="#e2e8f0" strokeWidth="2.5" className="chalk-draw" style={{ animationDelay: '350ms' }} />}
          <path pathLength={1} d="M80 60V212" stroke={oppositeColor} strokeWidth="6" strokeLinecap="round" className="chalk-draw" />
          <path pathLength={1} d="M80 212H370" stroke={adjacentColor} strokeWidth="6" strokeLinecap="round" className="chalk-draw" style={{ animationDelay: '180ms' }} />
          <path pathLength={1} d="M80 60L370 212" stroke={hypotenuseColor} strokeWidth="6" strokeLinecap="round" className="chalk-draw" style={{ animationDelay: '360ms' }} />
          <path pathLength={1} d="M332 212A38 38 0 0 0 338 195" fill="none" stroke="#f8fafc" strokeWidth="2" className="chalk-draw" style={{ animationDelay: '480ms' }} />
          <text x="344" y="198" fill="#f8fafc" fontSize="18" fontWeight="700" className="font-handwriting">{triangle.angleLabel || 'θ'}</text>
          <text x="14" y="138" fill={oppositeColor} fontSize="15" fontWeight="800" className="font-handwriting">{triangle.opposite?.label || (lang === 'el' ? 'απέναντι' : 'opposite')}</text>
          <text x="188" y="240" fill={adjacentColor} fontSize="15" fontWeight="800" className="font-handwriting">{triangle.adjacent?.label || (lang === 'el' ? 'προσκ.' : 'adj.')}</text>
          <text x="215" y="114" fill={hypotenuseColor} fontSize="15" fontWeight="800" className="font-handwriting">{triangle.hypotenuse?.label || (lang === 'el' ? 'υποτ.' : 'hyp.')}</text>
        </svg>
      );
    }

    if (visual?.type === 'bars' && visual.bars) {
      const total = Math.min(24, Math.max(1, Math.floor(Number(visual.bars.total) || 1)));
      const filled = Math.min(total, Math.max(0, Math.floor(Number(visual.bars.filled) || 0)));
      const { label, color } = visual.bars;
      const segmentWidth = 390 / total;
      return (
        <svg viewBox="0 0 440 112" className="mx-auto w-full max-w-md" role="img" aria-label={lang === 'el' ? 'Ράβδος κλάσματος' : 'Fraction bar'}>
          {Array.from({ length: total }, (_, index) => (
            <rect
              key={index}
              x={24 + index * segmentWidth}
              y="26"
              width={Math.max(4, segmentWidth - 3)}
              height="48"
              rx="6"
              fill={index < filled ? color || '#38bdf8' : '#1e293b'}
              stroke={index < filled ? '#e0f2fe' : '#475569'}
              strokeWidth="1.5"
              style={{ animation: `whiteboard-node-in 260ms ease-out ${index * 65}ms both` }}
            />
          ))}
          <text x="24" y="98" fill="#fde68a" fontSize="15" fontWeight="700" className="font-handwriting">{label || `${filled}/${total}`}</text>
        </svg>
      );
    }

    const allNodes: Array<{ id: string; label: string; color?: string }> = visual?.type === 'diagram'
      ? visual.nodes || []
      : (step.diagram?.nodes || []).map((node) => ({ id: node.id, label: node.label }));
    const nodes = allNodes.slice(0, 18);
    const allEdges = visual?.type === 'diagram'
      ? visual.edges || []
      : (step.diagram?.links || []).map((link) => ({ from: link.from, to: link.to, label: link.label }));
    const edges = allEdges.slice(0, 32);
    if (nodes.length === 0) return null;

    const cols = Math.min(3, Math.max(1, nodes.length));
    const positioned = nodes.map((node, index) => ({
      node,
      x: cols === 1 ? 230 : cols === 2 ? 120 + (index % 2) * 220 : 80 + (index % 3) * 150,
      y: 46 + Math.floor(index / cols) * 82,
    }));
    const height = Math.max(106, Math.ceil(positioned.length / cols) * 82 + 24);
    const nodeColors = ['#38bdf8', '#34d399', '#fbbf24', '#fb7185', '#a78bfa'];

    return (
      <svg viewBox={`0 0 460 ${height}`} className="mx-auto w-full max-w-md" role="img" aria-label={lang === 'el' ? 'Διάγραμμα εννοιών' : 'Concept diagram'}>
        <defs>
          <marker id={`flow-arrow-${id}`} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M1 1L7 4L1 7" fill="none" stroke="#67e8f9" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </marker>
        </defs>
        {edges.map((edge, index) => {
          const from = positioned.find(({ node }) => node.id === edge.from);
          const to = positioned.find(({ node }) => node.id === edge.to);
          if (!from || !to) return null;
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const midX = (from.x + to.x) / 2;
          const midY = (from.y + to.y) / 2;
          const curve = Math.abs(dy) < 10 ? -24 : 0;
          const startX = from.x + (Math.abs(dx) > 10 ? Math.sign(dx) * 44 : 0);
          const endX = to.x - (Math.abs(dx) > 10 ? Math.sign(dx) * 44 : 0);
          const startY = from.y + (Math.abs(dy) > 10 ? Math.sign(dy) * 18 : 0);
          const endY = to.y - (Math.abs(dy) > 10 ? Math.sign(dy) * 18 : 0);
          return (
            <g key={`${edge.from}-${edge.to}-${index}`}>
              <path
                pathLength={1}
                d={`M ${startX} ${startY} Q ${midX} ${midY + curve} ${endX} ${endY}`}
                fill="none"
                stroke="#67e8f9"
                strokeOpacity="0.9"
                strokeWidth="2.4"
                strokeLinecap="round"
                markerEnd={`url(#flow-arrow-${id})`}
                className="chalk-draw"
                style={{ animationDelay: `${160 + index * 140}ms` }}
              />
              {edge.label && (
                <text x={midX} y={midY + curve - 6} textAnchor="middle" fill="#cbd5e1" fontSize="10" fontWeight="600" className="font-handwriting">
                  {edge.label.slice(0, 18)}
                </text>
              )}
            </g>
          );
        })}
        {positioned.map(({ node, x, y }, index) => {
          const color = node.color || nodeColors[index % nodeColors.length];
          const label = typeof node.label === 'string'
            ? (node.label.length > 16 ? `${node.label.slice(0, 15)}…` : node.label)
            : '•';
          return (
            <g key={node.id} style={{ animation: `whiteboard-node-in 380ms ease-out ${Math.min(index * 110, 550)}ms both` }}>
              <rect x={x - 56} y={y - 18} width="112" height="36" rx="12" fill="rgba(15,23,42,0.92)" stroke={color} strokeWidth="2.2" />
              <text x={x} y={y + 4} textAnchor="middle" fill={color} fontSize="12" fontWeight="700" className="font-handwriting">{label}</text>
            </g>
          );
        })}
      </svg>
    );
  } catch {
    return null;
  }
}

export const InteractiveWhiteboard: React.FC<InteractiveWhiteboardProps> = ({
  board,
  currentTheme,
  lang,
  isActive = true,
  onActiveStepChange,
  onAskInsideBoard,
  persistKey,
}) => {
  const initialSteps = useMemo(
    () => Array.isArray(board?.steps)
      ? board.steps.filter((step): step is InteractiveWhiteboardStep => Boolean(step && typeof step === 'object' && /[\p{L}\p{N}]/u.test(cleanBoardText(step.board))))
      : [],
    [board?.steps],
  );
  const boardTitle = typeof board?.title === 'string' && board.title.trim() ? board.title : (lang === 'el' ? 'Μάθημα' : 'Lesson');
  const fallbackStepText = lang === 'el' ? 'Δεν υπάρχουν αρκετά στοιχεία για αυτό το βήμα.' : 'Not enough info for this step.';
  const initialSignature = `${boardTitle}::${initialSteps
    .map((step) => `${cleanBoardText(step.board)}~${cleanBoardText(step.note || step.speech || '')}~${step.checkQuestion?.question ?? ''}`)
    .join('|')}`;
  const storageKey = persistKey ? `nickbee-whiteboard-state:${persistKey}` : '';
  const savedState = useMemo<SavedWhiteboardState | null>(() => {
    if (!storageKey) return null;
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SavedWhiteboardState;
      return parsed && parsed.signature === initialSignature ? parsed : null;
    } catch {
      return null;
    }
  }, [storageKey, initialSignature]);

  const [steps, setSteps] = useState<InteractiveWhiteboardStep[]>(initialSteps);
  const [boardInput, setBoardInput] = useState('');
  const [isRefining, setIsRefining] = useState(false);
  const [refineError, setRefineError] = useState('');
  const stepCount = Math.max(steps.length, 1);

  const [revealedCount, setRevealedCount] = useState(() => (savedState
    ? Math.min(Math.max(1, savedState.revealedCount), Math.max(1, initialSteps.length))
    : (initialSteps.length > 0 ? 1 : 0)));
  const [typedCount, setTypedCount] = useState(savedState ? savedState.typedCount : 0);
  const [completedSteps, setCompletedSteps] = useState<Set<number>>(() => new Set(savedState?.completed || []));
  const [isPlaying, setIsPlaying] = useState(initialSteps.length > 0 && !savedState);
  const [isFinished, setIsFinished] = useState(savedState ? savedState.isFinished : false);
  // The pen always writes. After each step it waits for the arrow; back replays the writing.
  const [speedMultiplier, setSpeedMultiplier] = useState<(typeof SPEED_OPTIONS)[number]>(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panDragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Adaptive quiz state per step
  const [quizPhases, setQuizPhases] = useState<Record<number, QuizPhase>>(savedState?.quizPhases || {});
  const [quizAnswers, setQuizAnswers] = useState<Record<number, number>>(savedState?.quizAnswers || {});
  const [retryAnswers, setRetryAnswers] = useState<Record<number, number>>(savedState?.retryAnswers || {});
  const [quizWrite, setQuizWrite] = useState<QuizWriteState | null>(savedState?.quizWrite || null);

  const viewportRef = useRef<HTMLDivElement>(null);
  const activeCardRef = useRef<HTMLElement | null>(null);
  const quizTimersRef = useRef<number[]>([]);
  const diagramId = useId().replace(/:/g, '');
  const activeStepIndex = Math.max(0, Math.min(revealedCount - 1, steps.length - 1));
  const activeStep = steps[activeStepIndex];

  const clearQuizTimers = useCallback(() => {
    quizTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    quizTimersRef.current = [];
  }, []);

  // Signature of the real content. A parent render or a poll builds a new board object,
  // but the text stays the same, so the typing must not restart.
  const boardSignature = initialSignature;
  // Last applied content. A new signature means the text really changed.
  // A restored board starts with its saved signature, so the typing does not restart.
  const appliedSignatureRef = useRef<string | null>(savedState ? initialSignature : null);

  useEffect(() => {
    if (appliedSignatureRef.current === boardSignature) return;
    const isFirstApply = appliedSignatureRef.current === null;
    appliedSignatureRef.current = boardSignature;
    // Keep local steps that the student added from inside the board.
    setSteps((current) => (current.length > initialSteps.length
      ? [...initialSteps, ...current.slice(initialSteps.length)]
      : initialSteps));
    // New text (stream or refresh) must not restart the lesson.
    if (!isFirstApply) return;
    clearQuizTimers();
    setRevealedCount(initialSteps.length > 0 ? 1 : 0);
    setTypedCount(0);
    setCompletedSteps(new Set());
    setQuizPhases({});
    setQuizAnswers({});
    setRetryAnswers({});
    setRefineError('');
    setIsFinished(false);
    setIsPlaying(initialSteps.length > 0);
  }, [boardSignature, initialSteps, clearQuizTimers]);

  useEffect(() => () => clearQuizTimers(), [clearQuizTimers]);

  const preparedSteps = useMemo(
    () => steps.map((step) => {
      const text = safePrepareBoardText(step.board, fallbackStepText);
      const tokens = tokenizeForHandwriting(text);
      return { text, tokens };
    }),
    [steps, fallbackStepText],
  );

  const activePrepared = preparedSteps[activeStepIndex] ?? { text: '', tokens: [] };

  useEffect(() => {
    if (isActive && activeStep) onActiveStepChange?.(activeStep, activeStepIndex);
  }, [activeStep, activeStepIndex, isActive, onActiveStepChange]);

  useEffect(() => {
    if (!isActive || !activeCardRef.current) return;
    activeCardRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [activeStepIndex, isActive, revealedCount]);

  // Restored board: show the saved step complete and paused, so the pen does not rewrite old steps.
  useEffect(() => {
    if (!savedState) return;
    const total = preparedSteps[activeStepIndex]?.tokens.length ?? 0;
    setCompletedSteps((prev) => {
      if (prev.has(activeStepIndex) || total === 0) return prev;
      const next = new Set(prev);
      next.add(activeStepIndex);
      return next;
    });
    setTypedCount(total);
    setQuizWrite((cur) => (cur && cur.active
      ? { ...cur, active: false, visible: tokenizeForHandwriting(cur.text).length }
      : cur));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Smooth, realistic lecture-speed character writing. It stops at the end of each step and waits for the arrow.
  useEffect(() => {
    if (!isActive || !isPlaying || isFinished || steps.length === 0) return;

    const totalTokens = activePrepared.tokens.length;
    if (completedSteps.has(activeStepIndex)) {
      const phase = quizPhases[activeStepIndex] || 'initial';
      const hasQuiz = Boolean(activeStep?.checkQuestion?.question && Array.isArray(activeStep.checkQuestion.options));
      if (hasQuiz && phase !== 'done' && phase !== 'retry-tip') {
        setIsPlaying(false);
        return;
      }
      if (activeStepIndex >= steps.length - 1) {
        setIsFinished(true);
        setIsPlaying(false);
        return;
      }
      // Manual mode: the step is done. Wait for the student's arrow.
      setIsPlaying(false);
      return;
    }

    if (totalTokens === 0) {
      setCompletedSteps((prev) => new Set(prev).add(activeStepIndex));
      return;
    }

    // Natural chalk handwriting pace (~38ms per char at 1x, slightly faster for long notes).
    const baseMs = totalTokens > 180 ? 22 : totalTokens > 100 ? 30 : 40;
    const intervalMs = Math.max(14, Math.round(baseMs / speedMultiplier));
    const timer = window.setInterval(() => {
      setTypedCount((prev) => {
        const next = prev + 1;
        if (next >= totalTokens) {
          window.clearInterval(timer);
          setCompletedSteps((current) => new Set(current).add(activeStepIndex));
          return totalTokens;
        }
        return next;
      });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [
    activePrepared.tokens.length,
    activeStep,
    activeStepIndex,
    completedSteps,
    isActive,
    isFinished,
    isPlaying,
    quizPhases,
    speedMultiplier,
    steps.length,
  ]);

  // Save the board progress (step, quiz state) per conversation, so a return shows the same step.
  useEffect(() => {
    if (!storageKey) return;
    // Do not write to localStorage on every pen tick while a step is still writing.
    if (isPlaying && !completedSteps.has(activeStepIndex)) return;
    try {
      const payload: SavedWhiteboardState = {
        signature: initialSignature,
        revealedCount,
        completed: [...completedSteps],
        typedCount,
        quizPhases,
        quizAnswers,
        retryAnswers,
        quizWrite,
        isFinished,
      };
      localStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      // Storage can be full or blocked. The board still works.
    }
  }, [
    storageKey,
    initialSignature,
    activeStepIndex,
    completedSteps,
    typedCount,
    isFinished,
    isPlaying,
    quizAnswers,
    quizPhases,
    quizWrite,
    retryAnswers,
    revealedCount,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const revealAll = useCallback(() => {
    clearQuizTimers();
    setRevealedCount(steps.length);
    setCompletedSteps(new Set(steps.map((_, index) => index)));
    setTypedCount(preparedSteps[steps.length - 1]?.tokens.length ?? 0);
    setIsPlaying(false);
    setIsFinished(true);
  }, [clearQuizTimers, preparedSteps, steps]);

  const replayBoard = useCallback(() => {
    clearQuizTimers();
    setRevealedCount(steps.length > 0 ? 1 : 0);
    setTypedCount(0);
    setCompletedSteps(new Set());
    setQuizPhases({});
    setQuizAnswers({});
    setRetryAnswers({});
    setIsFinished(false);
    setIsPlaying(steps.length > 0);
    viewportRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [clearQuizTimers, steps.length]);

  const resetStepForReplay = useCallback((stepIdx: number) => {
    setCompletedSteps((prev) => {
      if (!prev.has(stepIdx)) return prev;
      const next = new Set(prev);
      next.delete(stepIdx);
      return next;
    });
    setQuizPhases((prev) => {
      if (!(stepIdx in prev)) return prev;
      const next = { ...prev };
      delete next[stepIdx];
      return next;
    });
    setQuizAnswers((prev) => {
      if (!(stepIdx in prev)) return prev;
      const next = { ...prev };
      delete next[stepIdx];
      return next;
    });
    setRetryAnswers((prev) => {
      if (!(stepIdx in prev)) return prev;
      const next = { ...prev };
      delete next[stepIdx];
      return next;
    });
    setQuizWrite((prev) => (prev && prev.stepIdx === stepIdx ? null : prev));
  }, []);

  const advanceToNextStep = useCallback(() => {
    if (steps.length === 0) return;
    if (revealedCount >= steps.length) {
      setIsPlaying(false);
      setIsFinished(true);
      return;
    }
    clearQuizTimers();
    const targetIdx = revealedCount;
    resetStepForReplay(targetIdx);
    setIsFinished(false);
    setTypedCount(0);
    setRevealedCount((count) => Math.min(steps.length, count + 1));
    setIsPlaying(true);
  }, [clearQuizTimers, resetStepForReplay, revealedCount, steps.length]);

  const goPrevious = () => {
    if (revealedCount <= 1) return;
    clearQuizTimers();
    const prevCount = revealedCount - 1;
    const prevIdx = prevCount - 1;
    // Back replays the pen writing of the previous step.
    resetStepForReplay(prevIdx);
    setIsFinished(false);
    setRevealedCount(prevCount);
    setTypedCount(0);
    setIsPlaying(true);
  };

  const goNext = () => {
    if (steps.length === 0) return;
    if (!completedSteps.has(activeStepIndex)) {
      setCompletedSteps((prev) => new Set(prev).add(activeStepIndex));
      setTypedCount(activePrepared.tokens.length);
      if (activeStepIndex >= steps.length - 1) {
        setIsPlaying(false);
        setIsFinished(true);
      }
      return;
    }
    advanceToNextStep();
  };

  const togglePlayPause = () => {
    if (isFinished) {
      replayBoard();
      return;
    }
    if (!isPlaying && completedSteps.has(activeStepIndex) && activeStepIndex < steps.length - 1) {
      advanceToNextStep();
      return;
    }
    setIsPlaying((playing) => !playing);
  };

  const cycleSpeed = () => {
    const currentIndex = SPEED_OPTIONS.indexOf(speedMultiplier);
    setSpeedMultiplier(SPEED_OPTIONS[(currentIndex + 1) % SPEED_OPTIONS.length]);
  };

  // Adaptive quiz flow: after an answer the question disappears and the answer is written with the pen.
  const handleInitialQuizAnswer = (stepIdx: number, optionIndex: number) => {
    if (quizAnswers[stepIdx] !== undefined) return;
    const cq = steps[stepIdx]?.checkQuestion;
    if (!cq) return;

    setQuizAnswers((prev) => ({ ...prev, [stepIdx]: optionIndex }));
    const isCorrect = optionIndex === cq.correctIndex;
    setQuizPhases((prev) => ({ ...prev, [stepIdx]: isCorrect ? 'exiting-correct' : 'exiting-wrong' }));
    const answerText = isCorrect
      ? `✓ ${cq.explanation || (lang === 'el' ? 'Μπράβο! Προχωράμε παρακάτω!' : 'Correct! Moving on!')}`
      : (cq.retryExplanation || cq.explanation || (lang === 'el' ? 'Κανένα πρόβλημα, ας το δούμε αλλιώς!' : 'No worries, let us look at it another way!'));
    const nextPhase: QuizPhase = !isCorrect && cq.retryQuestion ? 'retry-quiz' : 'done';
    const timer = window.setTimeout(() => {
      setQuizWrite({ stepIdx, text: answerText, visible: 0, active: true, nextPhase });
      setQuizPhases((prev) => ({ ...prev, [stepIdx]: 'writing-answer' }));
    }, 700);
    quizTimersRef.current.push(timer);
  };

  const handleRetryQuizAnswer = (stepIdx: number, optionIndex: number) => {
    if (retryAnswers[stepIdx] !== undefined) return;
    const cq = steps[stepIdx]?.checkQuestion;
    if (!cq) return;
    setRetryAnswers((prev) => ({ ...prev, [stepIdx]: optionIndex }));
    setQuizPhases((prev) => ({ ...prev, [stepIdx]: 'retry-exiting' }));
    const answerText = `✓ ${cq.retryQuestion?.explanation || cq.explanation || (lang === 'el' ? 'Ωραία, προχωράμε στο επόμενο βήμα!' : 'Great, moving to the next step!')}`;
    const timer = window.setTimeout(() => {
      setQuizWrite({ stepIdx, text: answerText, visible: 0, active: true, nextPhase: 'done' });
      setQuizPhases((prev) => ({ ...prev, [stepIdx]: 'writing-retry' }));
    }, 650);
    quizTimersRef.current.push(timer);
  };

  // Pen effect for the written quiz answer.
  useEffect(() => {
    if (!quizWrite || !quizWrite.active) return;
    const total = tokenizeForHandwriting(quizWrite.text).length;
    const baseMs = total > 180 ? 22 : total > 100 ? 30 : 38;
    const intervalMs = Math.max(14, Math.round(baseMs / speedMultiplier));
    const timer = window.setInterval(() => {
      setQuizWrite((cur) => {
        if (!cur || !cur.active) return cur;
        const nextVisible = Math.min(total, cur.visible + 1);
        return nextVisible >= total
          ? { ...cur, visible: total, active: false }
          : { ...cur, visible: nextVisible };
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quizWrite?.stepIdx, quizWrite?.text, quizWrite?.active, speedMultiplier]);

  // After the written answer is complete, move the quiz to its next phase (done or retry).
  useEffect(() => {
    if (!quizWrite || quizWrite.active) return;
    const phase = quizPhases[quizWrite.stepIdx];
    if (phase === quizWrite.nextPhase) return;
    setQuizPhases((prev) => ({ ...prev, [quizWrite.stepIdx]: quizWrite.nextPhase }));
  }, [quizPhases, quizWrite]);

  const submitInsideBoard = async (customText?: string) => {
    const request = (customText ?? boardInput).trim();
    if (!request || !onAskInsideBoard || isRefining) return;
    setIsRefining(true);
    setRefineError('');
    const currentSummary = steps
      .slice(0, revealedCount)
      .map((item, idx) => `${idx + 1}. [${getStepLabel(item, idx, steps.length, lang)}] ${cleanBoardText(item.board)}`)
      .join('\n');
    const prompt = [
      `Θέμα πίνακα: ${boardTitle}`,
      `Τι έχει ήδη γραφτεί στον πίνακα:\n${currentSummary}`,
      `Αίτημα μαθητή ΤΩΡΑ πάνω στον πίνακα: ${request}`,
      'Δημιούργησε ΝΕΑ βήματα διάλεξης που απαντούν ακριβώς σε αυτό το αίτημα (π.χ. πιο απλή εξήγηση, νέο παράδειγμα, σχέδιο molecule/reaction/diagram ή checkQuestion κουίζ): 1 έως 2 βήματα για θεωρία, ή έως 4 βήματα όταν ζητείται άσκηση (1 βήμα εκφώνηση + 1 βήμα για κάθε υποερώτημα με τη λύση του). Μην επαναλαμβάνεις όσα έχουν ήδη γραφτεί. Επέστρεψε ΜΟΝΟ έγκυρο JSON {"title":"...","steps":[{"label":"Συγκεκριμένος τίτλος","board":"...","note":"...","visual":{"type":"none"}}]} χωρίς ** ή markdown fences.',
    ].join('\n\n');

    try {
      const responseText = await onAskInsideBoard(prompt);
      const parsed = parseInteractiveWhiteboard(responseText, true);
      const additions = parsed.board?.steps.filter((step) => /[\p{L}\p{N}]{2,}/u.test(cleanBoardText(step.board))) || [];
      if (additions.length === 0) {
        throw new Error(lang === 'el' ? 'Δεν δημιουργήθηκε νέο βήμα. Δοκίμασε ξανά.' : 'Could not add a new step. Please try again.');
      }
      const nextStartIndex = steps.length;
      setSteps((prev) => [...prev, ...additions]);
      setRevealedCount(nextStartIndex + 1);
      setTypedCount(0);
      setIsFinished(false);
      setIsPlaying(true);
      setBoardInput('');
    } catch (error) {
      setRefineError(error instanceof Error ? error.message : (lang === 'el' ? 'Αποτυχία ενημέρωσης πίνακα.' : 'Failed to update board.'));
    } finally {
      setIsRefining(false);
    }
  };

  const visibleSteps = steps.slice(0, revealedCount);
  const progressPercent = Math.round((Math.min(revealedCount, stepCount) / stepCount) * 100);
  const activeQuizPhase = quizPhases[activeStepIndex] || 'initial';
  const activeHasPendingQuiz = Boolean(
    activeStep?.checkQuestion?.question &&
    Array.isArray(activeStep.checkQuestion.options) &&
    activeQuizPhase !== 'done' &&
    activeQuizPhase !== 'retry-tip',
  );

  const handleCanvasWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      setZoom((current) => event.deltaY > 0
        ? Math.max(0.75, Number((current - 0.1).toFixed(2)))
        : Math.min(1.4, Number((current + 0.1).toFixed(2))));
    }
  };

  const handleCanvasPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, input, textarea, a')) return;
    panDragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    setIsPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleCanvasPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag) return;
    setPan({
      x: drag.panX + event.clientX - drag.startX,
      y: drag.panY + event.clientY - drag.startY,
    });
  };

  const endCanvasPan = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!panDragRef.current) return;
    panDragRef.current = null;
    setIsPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleNotUnderstood = () => {
    void submitInsideBoard(
      lang === 'el'
        ? 'Δεν κατάλαβα το τελευταίο μέρος. Εξήγησέ το ξανά πολύ πιο απλά, χρησιμοποιώντας ένα καθημερινό παράδειγμα και χωρίς επανάληψη των ίδιων λέξεων.'
        : 'I did not understand the last part. Explain it again much more simply, using one everyday example and without repeating the same wording.',
    );
  };

  return (
    <section
      className={`flex min-h-0 flex-col overflow-hidden border ${currentTheme.classes.borderPrimary} bg-slate-950 text-slate-100 shadow-2xl ${isFullscreen ? 'fixed inset-0 z-50 h-dvh w-screen rounded-none border-0' : 'rounded-2xl'}`}
    >
      {/* Compact lecture top bar */}
      <header className="flex items-center justify-between gap-2 border-b border-white/10 bg-slate-950/95 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-amber-400/35 bg-amber-400/15 text-amber-200">
            <Sparkles className="size-4" />
          </span>
          <div className="min-w-0">
            <h3 className="font-handwriting truncate text-base font-extrabold text-amber-100">{boardTitle}</h3>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isFinished && (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
              <Check className="size-3" />
              {lang === 'el' ? 'Τέλος' : 'Done'}
            </span>
          )}
          <button
            type="button"
            onClick={() => setIsFullscreen((full) => !full)}
            className="rounded-lg border border-white/10 p-1.5 text-cyan-200 hover:border-cyan-300/50 hover:bg-cyan-400/10 cursor-pointer"
            title={isFullscreen ? (lang === 'el' ? 'Επαναφορά' : 'Restore') : (lang === 'el' ? 'Πλήρης οθόνη' : 'Fullscreen')}
            aria-label={isFullscreen ? (lang === 'el' ? 'Επαναφορά' : 'Restore') : (lang === 'el' ? 'Πλήρης οθόνη' : 'Fullscreen')}
          >
            {isFullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </button>
        </div>
      </header>

      {/* Handwritten Astra-style blackboard canvas */}
      <div
        ref={viewportRef}
        className={`relative overflow-y-auto overflow-x-auto px-4 py-5 sm:px-6 sm:py-6 select-none ${isPanning ? 'cursor-grabbing' : 'cursor-grab'} ${isFullscreen ? 'min-h-0 flex-1' : 'max-h-[min(70vh,760px)] min-h-92'}`}
        onWheel={handleCanvasWheel}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={endCanvasPan}
        onPointerCancel={endCanvasPan}
        style={{
          backgroundColor: '#071420',
          backgroundImage:
            'radial-gradient(circle at 12% 12%, rgba(56,189,248,0.12), transparent 36%), radial-gradient(circle at 88% 82%, rgba(251,191,36,0.09), transparent 34%), radial-gradient(rgba(148,163,184,0.14) 1px, transparent 1px)',
          backgroundSize: '100% 100%, 100% 100%, 22px 22px',
        }}
      >
        <div
          className="mx-auto max-w-4xl origin-top transition-transform duration-200"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            width: zoom > 1 ? `${Math.round(100 / zoom)}%` : undefined,
          }}
        >
          {steps.length === 0 ? (
            <div className="flex min-h-56 flex-col items-center justify-center gap-2 text-center text-slate-300">
              <Sparkles className="size-7 text-amber-300/70" />
              <p className="font-handwriting text-base">{fallbackStepText}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-12 md:gap-5">
              {visibleSteps.map((step, index) => {
                const palette = ACCENT_PALETTE[index % ACCENT_PALETTE.length];
                const stepLabel = getStepLabel(step, index, steps.length, lang);
                const isWriting = index === activeStepIndex && !completedSteps.has(index);
                const prepared = preparedSteps[index];
                const cleanBoard = cleanBoardText(step.board);
                const rawLiveText = prepared.tokens.slice(0, typedCount).join('');
                const displayedText = isWriting ? rawLiveText : prepared.text;
                const cleanNote = cleanBoardText(step.note || step.speech || '');
                const showNote = !isDuplicateNote(cleanBoard, cleanNote);
                const hasVisual = Boolean((step.visual && step.visual.type !== 'none') || step.diagram);
                const showVisual = !isWriting || (prepared.tokens.length > 0 && typedCount >= Math.ceil(prepared.tokens.length * 0.4));
                const showExtras = !isWriting;
                const cardSpanClass = getCardSpanClass(step, index, steps.length);

                const cq = step.checkQuestion;
                const hasQuiz = Boolean(cq && typeof cq.question === 'string' && Array.isArray(cq.options) && cq.options.length > 0);
                const phase: QuizPhase = quizPhases[index] || 'initial';
                const initialAnswer = quizAnswers[index];
                const retryAnswer = retryAnswers[index];
                const stepQuizWrite = quizWrite && quizWrite.stepIdx === index ? quizWrite : null;
                const showWrittenAnswer = Boolean(stepQuizWrite && (phase === 'writing-answer' || phase === 'writing-retry' || phase === 'done' || phase === 'retry-quiz'));
                const writtenTokens = stepQuizWrite ? tokenizeForHandwriting(stepQuizWrite.text) : [];

                return (
                  <article
                    key={`${index}-${step.board.slice(0, 20)}`}
                    ref={index === activeStepIndex ? activeCardRef : undefined}
                    className={`relative rounded-2xl border ${palette.border} ${palette.bg} p-4 sm:p-5 backdrop-blur-xs shadow-lg shadow-black/30 animate-[whiteboard-node-in_380ms_ease-out_both] ${cardSpanClass}`}
                  >
                    {/* Structured topic-specific lecture badge + flow arrow */}
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className={`font-handwriting inline-flex items-center gap-2 rounded-full border px-3 py-0.5 text-xs font-extrabold ${palette.badge}`}>
                        <span className="tabular-nums">{index + 1}.</span>
                        <span>{stepLabel}</span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        {index < steps.length - 1 && (
                          <span className={`text-xs opacity-60 ${palette.heading}`} aria-hidden="true">→</span>
                        )}
                        {completedSteps.has(index) && (
                          <Check className="size-4 text-emerald-300/80" />
                        )}
                      </div>
                    </div>

                    <WhiteboardRenderBoundary fallback={fallbackStepText}>
                      {/* Handwritten content: INLINE span while typing so pencil ALWAYS hugs the exact last letter! */}
                      {isWriting ? (
                        <p className="font-handwriting whitespace-pre-wrap text-[1.08rem] leading-8 text-slate-50 sm:text-[1.18rem] sm:leading-9">
                          <span>{displayedText}</span>
                          {isPlaying && <ProfessorPencilCursor />}
                        </p>
                      ) : (
                        <div className="font-handwriting whitespace-pre-wrap text-[1.08rem] leading-8 text-slate-50 sm:text-[1.18rem] sm:leading-9">
                          <MarkdownContent>{displayedText}</MarkdownContent>
                        </div>
                      )}

                      {/* Colored keyword highlights */}
                      {showExtras && Array.isArray(step.highlights) && step.highlights.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {step.highlights.map((highlight, hIdx) => (
                            typeof highlight?.text === 'string' && highlight.text.trim() ? (
                              <span
                                key={`${highlight.text}-${hIdx}`}
                                className={`font-handwriting rounded-full border px-2.5 py-0.5 text-xs font-bold ${getHighlightBadgeClass(highlight.color)}`}
                              >
                                {highlight.text}
                              </span>
                            ) : null
                          ))}
                        </div>
                      )}

                      {/* Key emphasis tags */}
                      {showExtras && Array.isArray(step.emphasis) && step.emphasis.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          {step.emphasis.map((term, eIdx) => (
                            typeof term === 'string' && term.trim() ? (
                              <span
                                key={`${term}-${eIdx}`}
                                className="font-handwriting text-sm font-extrabold text-amber-200 underline decoration-amber-400/70 decoration-2 underline-offset-4"
                              >
                                {term}
                              </span>
                            ) : null
                          ))}
                        </div>
                      )}

                      {/* Simplifications (crossed out → clean result) */}
                      {showExtras && Array.isArray(step.simplifications) && step.simplifications.length > 0 && (
                        <div className="mt-3 space-y-1">
                          {step.simplifications.map((change, cIdx) => (
                            <div key={`${change?.from}-${cIdx}`} className="font-handwriting flex flex-wrap items-center gap-2 text-sm">
                              <span className="text-rose-200/90 line-through decoration-rose-400 decoration-2">{change.from}</span>
                              <span className="font-bold text-cyan-300">→</span>
                              <span className="font-extrabold text-emerald-200">{change.to}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Hand-drawn visual (molecule / reaction / triangle / bars / concept tree) */}
                      {hasVisual && showVisual && (
                        <div className="mt-4 rounded-xl border border-white/10 bg-slate-950/65 p-3 sm:p-4 animate-[whiteboard-node-in_420ms_ease-out_both]">
                          <WhiteboardVisual step={step} id={`${diagramId}-${index}`} lang={lang} />
                        </div>
                      )}

                      {/* Short warm professor explanation */}
                      {showExtras && showNote && (
                        <div className={`mt-3 flex items-start gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-sm leading-6 ${palette.heading}`}>
                          <Lightbulb className="mt-1 size-4 shrink-0 text-amber-300" />
                          <div className="min-w-0 text-slate-100/95"><MarkdownContent>{cleanNote}</MarkdownContent></div>
                        </div>
                      )}

                      {/* Adaptive disappearing mini-quiz: the question fades away and the answer is written with the pen */}
                      {showExtras && hasQuiz && cq && (
                        <div className="mt-4 space-y-2.5">
                          {showWrittenAnswer && stepQuizWrite && (
                            <div className="rounded-xl border border-emerald-400/30 bg-emerald-950/20 px-3.5 py-2.5">
                              <div className="font-handwriting whitespace-pre-wrap text-sm leading-6 text-emerald-50">
                                {stepQuizWrite.active ? (
                                  <p className="whitespace-pre-wrap">
                                    <span>{writtenTokens.slice(0, stepQuizWrite.visible).join('')}</span>
                                    <ProfessorPencilCursor />
                                  </p>
                                ) : (
                                  <MarkdownContent>{stepQuizWrite.text}</MarkdownContent>
                                )}
                              </div>
                            </div>
                          )}
                          {(phase === 'initial' || phase === 'exiting-correct' || phase === 'exiting-wrong') && (
                            <div
                              className={`rounded-xl border border-amber-400/35 bg-amber-950/20 p-3.5 ${phase === 'exiting-correct' || phase === 'exiting-wrong' ? 'animate-quiz-exit pointer-events-none' : ''}`}
                            >
                              <div className="font-handwriting mb-2.5 text-sm font-bold text-amber-100">
                                <span className="mr-1.5" aria-hidden="true">🎯</span>
                                <span><MarkdownContent>{cq.question}</MarkdownContent></span>
                              </div>
                              <div className="grid gap-2 sm:grid-cols-2">
                                {cq.options.map((option, optionIndex) => {
                                  const isCorrect = optionIndex === cq.correctIndex;
                                  const isSelected = initialAnswer === optionIndex;
                                  const stateClass = initialAnswer === undefined
                                    ? 'border-white/15 bg-slate-900/60 text-slate-100 hover:border-amber-300/60 hover:bg-amber-400/10 cursor-pointer'
                                    : isCorrect
                                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100 font-bold'
                                      : isSelected
                                        ? 'border-rose-400 bg-rose-500/20 text-rose-100 font-bold'
                                        : 'border-white/10 bg-slate-950/40 text-slate-500';
                                  const letter = ['Α', 'Β', 'Γ', 'Δ'][optionIndex] ?? String(optionIndex + 1);
                                  return (
                                    <button
                                      key={`${optionIndex}-${option}`}
                                      type="button"
                                      onClick={() => handleInitialQuizAnswer(index, optionIndex)}
                                      disabled={initialAnswer !== undefined}
                                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all ${stateClass}`}
                                    >
                                      <span className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-black ${ANSWER_BADGE_STYLES[optionIndex % ANSWER_BADGE_STYLES.length]}`}>
                                        {letter}
                                      </span>
                                      <span className="font-handwriting min-w-0 text-sm"><MarkdownContent>{option}</MarkdownContent></span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {(phase === 'retry-quiz' || phase === 'retry-exiting') && cq.retryQuestion && (
                            <div
                              className={`space-y-2.5 rounded-xl border border-sky-400/35 bg-sky-950/25 p-3.5 animate-[whiteboard-node-in_360ms_ease-out_both] ${phase === 'retry-exiting' ? 'animate-quiz-exit pointer-events-none' : ''}`}
                            >
                              <div className="font-handwriting text-sm font-bold text-sky-100">
                                <span className="mr-1.5" aria-hidden="true">🤔</span>
                                <span><MarkdownContent>{cq.retryQuestion.question}</MarkdownContent></span>
                              </div>
                              <div className="grid gap-2 sm:grid-cols-2">
                                {cq.retryQuestion.options.map((option, optionIndex) => {
                                  const isCorrect = optionIndex === cq.retryQuestion?.correctIndex;
                                  const isSelected = retryAnswer === optionIndex;
                                  const stateClass = retryAnswer === undefined
                                    ? 'border-white/15 bg-slate-900/60 text-slate-100 hover:border-sky-300/60 hover:bg-sky-400/10 cursor-pointer'
                                    : isCorrect
                                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100 font-bold'
                                      : isSelected
                                        ? 'border-rose-400 bg-rose-500/20 text-rose-100 font-bold'
                                        : 'border-white/10 bg-slate-950/40 text-slate-500';
                                  const letter = ['Α', 'Β', 'Γ', 'Δ'][optionIndex] ?? String(optionIndex + 1);
                                  return (
                                    <button
                                      key={`retry-${optionIndex}-${option}`}
                                      type="button"
                                      onClick={() => handleRetryQuizAnswer(index, optionIndex)}
                                      disabled={retryAnswer !== undefined}
                                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all ${stateClass}`}
                                    >
                                      <span className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-black ${ANSWER_BADGE_STYLES[optionIndex % ANSWER_BADGE_STYLES.length]}`}>
                                        {letter}
                                      </span>
                                      <span className="font-handwriting min-w-0 text-sm"><MarkdownContent>{option}</MarkdownContent></span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {phase === 'retry-tip' && (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-400/35 bg-sky-950/25 p-3.5 animate-[whiteboard-node-in_360ms_ease-out_both]">
                              <div className="font-handwriting flex min-w-0 flex-1 items-start gap-2 text-sm leading-6 text-sky-100">
                                <Lightbulb className="mt-1 size-4 shrink-0 text-amber-300" />
                                <div className="min-w-0">
                                  <MarkdownContent>
                                    {cq.retryExplanation || cq.explanation || (lang === 'el' ? 'Κράτα την ιδέα από το παραπάνω βήμα και προχωράμε μαζί!' : 'Keep the idea from the step above and let us continue!')}
                                  </MarkdownContent>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </WhiteboardRenderBoundary>

                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Live in-board interactive bar — steer the professor right on the canvas! */}
      {onAskInsideBoard && (
        <div className="border-t border-white/10 bg-slate-900/70 px-3 py-2.5 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(lang === 'el'
              ? [
                  { icon: '💡', label: 'Πιο απλά', prompt: 'Εξήγησε το τελευταίο βήμα πολύ πιο απλά, με καθημερινό παράδειγμα.' },
                  { icon: '✏️', label: 'Παράδειγμα', prompt: 'Δώσε μου ένα συγκεκριμένο, λυμένο παράδειγμα πάνω σε αυτό.' },
                  { icon: '🎨', label: 'Σχέδιο', prompt: 'Φτιάξε μου ένα οπτικό διάγραμμα ή χημική δομή (molecule/reaction/diagram) που να το δείχνει καθαρά.' },
                  { icon: '🎯', label: 'Κουίζ', prompt: 'Κάνε μου ένα σύντομο διαδραστικό checkQuestion κουίζ με retryQuestion για να δω αν το κατάλαβα.' },
                  { icon: '🟢', label: 'Πιο εύκολη άσκηση', prompt: 'Δώσε μου μια πιο εύκολη άσκηση πάνω σε αυτό το θέμα, τύπου Τράπεζας Θεμάτων Πανελλαδικών: σύντομη εκφώνηση με δεδομένα και 3 υποερωτήματα (α), (β), (γ) με απλούστερα νούμερα. Ένα βήμα για την εκφώνηση και ένα βήμα λύσης για κάθε υποερώτημα.', className: 'border-emerald-400/50 bg-emerald-500/15 text-emerald-100 hover:border-emerald-300 hover:bg-emerald-500/25' },
                  { icon: '🔴', label: 'Πιο δύσκολη άσκηση', prompt: 'Δώσε μου μια πιο δύσκολη άσκηση πάνω σε αυτό το θέμα, τύπου Τράπεζας Θεμάτων Πανελλαδικών: σύντομη εκφώνηση με δεδομένα και 4 υποερωτήματα (α), (β), (γ), (δ) αυξανόμενης δυσκολίας, με ένα δύσκολο σημείο. Ένα βήμα για την εκφώνηση και ένα βήμα λύσης για κάθε υποερώτημα.', className: 'border-rose-400/50 bg-rose-500/15 text-rose-100 hover:border-rose-300 hover:bg-rose-500/25' },
                ]
              : [
                  { icon: '💡', label: 'Simpler', prompt: 'Explain the last step much more simply with an everyday analogy.' },
                  { icon: '✏️', label: 'Example', prompt: 'Give me one concrete worked example on this.' },
                  { icon: '🎨', label: 'Visual', prompt: 'Draw a visual diagram or chemical structure (molecule/reaction/diagram) showing this clearly.' },
                  { icon: '🎯', label: 'Quiz', prompt: 'Ask me a short interactive checkQuestion quiz with retryQuestion to check understanding.' },
                  { icon: '🟢', label: 'Easier exercise', prompt: 'Give me an easier exercise on this topic, in the style of the Greek Panhellenic topic bank: a short statement with data and 3 sub-questions (a), (b), (c) with simpler numbers. One step for the statement and one solution step per sub-question.', className: 'border-emerald-400/50 bg-emerald-500/15 text-emerald-100 hover:border-emerald-300 hover:bg-emerald-500/25' },
                  { icon: '🔴', label: 'Harder exercise', prompt: 'Give me a harder exercise on this topic, in the style of the Greek Panhellenic topic bank: a short statement with data and 4 sub-questions (a), (b), (c), (d) of increasing difficulty. One step for the statement and one solution step per sub-question.', className: 'border-rose-400/50 bg-rose-500/15 text-rose-100 hover:border-rose-300 hover:bg-rose-500/25' },
                ]
            ).map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={isRefining}
                onClick={() => void submitInsideBoard(chip.prompt)}
                className={`font-handwriting inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold transition disabled:opacity-40 cursor-pointer ${'className' in chip && chip.className ? chip.className : 'border-white/15 bg-slate-950/70 text-slate-200 hover:border-amber-400/50 hover:bg-amber-400/10 hover:text-amber-100'}`}
              >
                <span aria-hidden="true">{chip.icon}</span>
                <span>{chip.label}</span>
              </button>
            ))}
            {isRefining && (
              <span className="ml-auto font-handwriting inline-flex items-center gap-1.5 text-[11px] text-amber-200 animate-pulse">
                <Sparkles className="size-3" />
                {lang === 'el' ? 'Γράφει στον πίνακα…' : 'Writing on board…'}
              </span>
            )}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submitInsideBoard();
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={boardInput}
              onChange={(event) => setBoardInput(event.target.value)}
              disabled={isRefining}
              placeholder={lang === 'el' ? 'Ρώτησε ή άλλαξε τη συνέχεια εδώ στον πίνακα…' : 'Ask or steer the lesson right here on the board…'}
              className="font-handwriting min-w-0 flex-1 rounded-xl border border-white/15 bg-slate-950/90 px-3 py-1.5 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-cyan-400/60"
            />
            <button
              type="submit"
              disabled={!boardInput.trim() || isRefining}
              className="flex shrink-0 items-center justify-center rounded-xl border border-cyan-300/40 bg-cyan-400/20 p-2 text-cyan-100 hover:bg-cyan-400/30 disabled:opacity-40 cursor-pointer"
              title={lang === 'el' ? 'Αποστολή στον πίνακα' : 'Send to board'}
              aria-label={lang === 'el' ? 'Αποστολή στον πίνακα' : 'Send to board'}
            >
              <Send className="size-4" />
            </button>
          </form>
          {refineError && <p className="text-[11px] text-rose-300">{refineError}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-slate-950/95 px-3 py-2.5">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => setZoom((current) => Math.max(0.75, Number((current - 0.1).toFixed(2))))} className="rounded-lg border border-white/10 p-1.5 text-slate-300 hover:border-cyan-300/50 hover:text-white cursor-pointer" title={lang === 'el' ? 'Σμίκρυνση' : 'Zoom out'} aria-label={lang === 'el' ? 'Σμίκρυνση' : 'Zoom out'}><ZoomOut className="size-3.5" /></button>
          <button type="button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-[11px] tabular-nums text-slate-300 hover:border-cyan-300/50 hover:text-white cursor-pointer" title={lang === 'el' ? 'Επαναφορά θέσης' : 'Reset view'}><LocateFixed className="size-3" />{Math.round(zoom * 100)}%</button>
          <button type="button" onClick={() => setZoom((current) => Math.min(1.4, Number((current + 0.1).toFixed(2))))} className="rounded-lg border border-white/10 p-1.5 text-slate-300 hover:border-cyan-300/50 hover:text-white cursor-pointer" title={lang === 'el' ? 'Μεγέθυνση' : 'Zoom in'} aria-label={lang === 'el' ? 'Μεγέθυνση' : 'Zoom in'}><ZoomIn className="size-3.5" /></button>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={goPrevious} disabled={revealedCount <= 1} className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-slate-900/70 p-2 text-xs font-bold text-slate-200 hover:border-cyan-300/50 hover:text-white disabled:opacity-40 cursor-pointer" title={lang === 'el' ? 'Προηγούμενο βήμα' : 'Previous step'} aria-label={lang === 'el' ? 'Προηγούμενο βήμα' : 'Previous step'}><ChevronLeft className="size-4" /></button>
          <span className="text-[11px] tabular-nums text-slate-300">{Math.min(revealedCount, steps.length)}/{steps.length}</span>
          <button type="button" onClick={advanceToNextStep} disabled={isRefining || steps.length === 0 || revealedCount >= steps.length} className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-slate-900/70 p-2 text-xs font-bold text-slate-200 hover:border-cyan-300/50 hover:text-white disabled:opacity-40 cursor-pointer" title={lang === 'el' ? 'Επόμενο βήμα' : 'Next step'} aria-label={lang === 'el' ? 'Επόμενο βήμα' : 'Next step'}><ChevronRight className="size-4" /></button>
          <button type="button" onClick={handleNotUnderstood} disabled={isRefining || steps.length === 0} className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300/35 bg-rose-400/10 px-3.5 py-2 text-xs font-bold text-rose-100 hover:bg-rose-400/20 disabled:opacity-40 cursor-pointer"><HelpCircle className="size-3.5" />{lang === 'el' ? 'Δεν το κατάλαβα' : 'I did not understand'}</button>
        </div>
      </div>
    </section>
  );
};
