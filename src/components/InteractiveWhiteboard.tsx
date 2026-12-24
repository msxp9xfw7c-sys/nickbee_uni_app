import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  FastForward,
  Lightbulb,
  ListChecks,
  LocateFixed,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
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
}

type QuizPhase =
  | 'initial'
  | 'exiting-correct'
  | 'exiting-wrong'
  | 'retry-quiz'
  | 'retry-tip'
  | 'retry-exiting'
  | 'done';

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
      <span className="absolute -bottom-0.5 -left-0.5 size-2 rounded-full bg-amber-300/90 blur-[1px] animate-ink-dot" />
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
}) => {
  const initialSteps = useMemo(
    () => Array.isArray(board?.steps)
      ? board.steps.filter((step): step is InteractiveWhiteboardStep => Boolean(step && typeof step === 'object' && /[\p{L}\p{N}]/u.test(cleanBoardText(step.board))))
      : [],
    [board?.steps],
  );
  const [steps, setSteps] = useState<InteractiveWhiteboardStep[]>(initialSteps);
  const [boardInput, setBoardInput] = useState('');
  const [isRefining, setIsRefining] = useState(false);
  const [refineError, setRefineError] = useState('');
  const stepCount = Math.max(steps.length, 1);
  const boardTitle = typeof board?.title === 'string' && board.title.trim() ? board.title : (lang === 'el' ? 'Μάθημα' : 'Lesson');
  const fallbackStepText = lang === 'el' ? 'Δεν υπάρχουν αρκετά στοιχεία για αυτό το βήμα.' : 'Not enough info for this step.';

  const [revealedCount, setRevealedCount] = useState(steps.length > 0 ? 1 : 0);
  const [typedCount, setTypedCount] = useState(0);
  const [completedSteps, setCompletedSteps] = useState<Set<number>>(() => new Set());
  const [isPlaying, setIsPlaying] = useState(steps.length > 0);
  const [isFinished, setIsFinished] = useState(false);
  // Default OFF so the professor waits for student approval ("Το κατάλαβα →").
  const [autoAdvance, setAutoAdvance] = useState(false);
  const [speedMultiplier, setSpeedMultiplier] = useState<(typeof SPEED_OPTIONS)[number]>(1);
  const [zoom, setZoom] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Adaptive quiz state per step
  const [quizPhases, setQuizPhases] = useState<Record<number, QuizPhase>>({});
  const [quizAnswers, setQuizAnswers] = useState<Record<number, number>>({});
  const [retryAnswers, setRetryAnswers] = useState<Record<number, number>>({});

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

  const boardSignature = useMemo(
    () => `${boardTitle}::${initialSteps.map((step) => step.board).join('|')}`,
    [boardTitle, initialSteps],
  );

  useEffect(() => {
    clearQuizTimers();
    setSteps(initialSteps);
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

  // Smooth, realistic lecture-speed character writing (zero voice / zero stalls).
  useEffect(() => {
    if (!isActive || !isPlaying || isFinished || steps.length === 0) return;

    const totalTokens = activePrepared.tokens.length;
    if (completedSteps.has(activeStepIndex)) {
      const phase = quizPhases[activeStepIndex] || 'initial';
      const hasQuiz = Boolean(activeStep?.checkQuestion?.question && Array.isArray(activeStep.checkQuestion.options));
      if (hasQuiz && phase !== 'done') {
        setIsPlaying(false);
        return;
      }
      if (activeStepIndex >= steps.length - 1) {
        setIsFinished(true);
        setIsPlaying(false);
        return;
      }
      if (!autoAdvance) {
        // Student approval mode: pause cleanly and wait for "Το κατάλαβα →".
        setIsPlaying(false);
        return;
      }
      const nextTimer = window.setTimeout(() => {
        setTypedCount(0);
        setRevealedCount((count) => Math.min(steps.length, count + 1));
      }, Math.round(900 / speedMultiplier));
      return () => window.clearTimeout(nextTimer);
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
    autoAdvance,
    completedSteps,
    isActive,
    isFinished,
    isPlaying,
    quizPhases,
    speedMultiplier,
    steps.length,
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

  const advanceToNextStep = useCallback(() => {
    if (steps.length === 0) return;
    if (revealedCount >= steps.length) {
      setIsPlaying(false);
      setIsFinished(true);
      return;
    }
    setIsFinished(false);
    setTypedCount(0);
    setRevealedCount((count) => Math.min(steps.length, count + 1));
    setIsPlaying(true);
  }, [revealedCount, steps.length]);

  const goPrevious = () => {
    if (revealedCount <= 1) return;
    const prevCount = revealedCount - 1;
    setIsPlaying(false);
    setIsFinished(false);
    setRevealedCount(prevCount);
    setCompletedSteps((prev) => new Set(prev).add(prevCount - 1));
    setTypedCount(preparedSteps[prevCount - 1]?.tokens.length ?? 0);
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

  // Adaptive quiz flow: fades & removes quiz after answering, advances on correct, adapts with follow-up on wrong!
  const handleInitialQuizAnswer = (stepIdx: number, optionIndex: number) => {
    if (quizAnswers[stepIdx] !== undefined) return;
    const cq = steps[stepIdx]?.checkQuestion;
    if (!cq) return;

    setQuizAnswers((prev) => ({ ...prev, [stepIdx]: optionIndex }));
    const isCorrect = optionIndex === cq.correctIndex;

    if (isCorrect) {
      const t1 = window.setTimeout(() => {
        setQuizPhases((prev) => ({ ...prev, [stepIdx]: 'exiting-correct' }));
      }, 950);
      const t2 = window.setTimeout(() => {
        setQuizPhases((prev) => ({ ...prev, [stepIdx]: 'done' }));
        if (stepIdx < steps.length - 1 && stepIdx === revealedCount - 1) {
          advanceToNextStep();
        } else if (stepIdx === steps.length - 1) {
          setIsFinished(true);
          setIsPlaying(false);
        }
      }, 1400);
      quizTimersRef.current.push(t1, t2);
    } else {
      const t1 = window.setTimeout(() => {
        setQuizPhases((prev) => ({ ...prev, [stepIdx]: 'exiting-wrong' }));
      }, 1350);
      const t2 = window.setTimeout(() => {
        setQuizPhases((prev) => ({
          ...prev,
          [stepIdx]: cq.retryQuestion ? 'retry-quiz' : 'retry-tip',
        }));
      }, 1800);
      quizTimersRef.current.push(t1, t2);
    }
  };

  const handleRetryQuizAnswer = (stepIdx: number, optionIndex: number) => {
    if (retryAnswers[stepIdx] !== undefined) return;
    setRetryAnswers((prev) => ({ ...prev, [stepIdx]: optionIndex }));

    const t1 = window.setTimeout(() => {
      setQuizPhases((prev) => ({ ...prev, [stepIdx]: 'retry-exiting' }));
    }, 1250);
    const t2 = window.setTimeout(() => {
      setQuizPhases((prev) => ({ ...prev, [stepIdx]: 'done' }));
      if (stepIdx < steps.length - 1 && stepIdx === revealedCount - 1) {
        advanceToNextStep();
      } else if (stepIdx === steps.length - 1) {
        setIsFinished(true);
        setIsPlaying(false);
      }
    }, 1700);
    quizTimersRef.current.push(t1, t2);
  };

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
      'Δημιούργησε 1 έως 2 ΝΕΑ βήματα διάλεξης που απαντούν ακριβώς σε αυτό το αίτημα (π.χ. πιο απλή εξήγηση, νέο παράδειγμα, σχέδιο molecule/reaction/diagram ή checkQuestion κουίζ). Μην επαναλαμβάνεις όσα έχουν ήδη γραφτεί. Επέστρεψε ΜΟΝΟ έγκυρο JSON {"title":"...","steps":[{"label":"Συγκεκριμένος τίτλος","board":"...","note":"...","visual":{"type":"none"}}]} χωρίς ** ή markdown fences.',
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
  const waitingForStudentApproval =
    completedSteps.has(activeStepIndex) &&
    !isPlaying &&
    !isFinished &&
    activeStepIndex < steps.length - 1 &&
    !activeHasPendingQuiz;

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
          <span className="rounded-md bg-white/5 px-2 py-0.5 text-[11px] font-bold tabular-nums text-cyan-200">
            {Math.min(revealedCount, stepCount)}/{stepCount}
          </span>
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
        className={`relative overflow-y-auto overflow-x-auto px-4 py-5 sm:px-6 sm:py-6 ${isFullscreen ? 'min-h-0 flex-1' : 'max-h-[min(70vh,760px)] min-h-92'}`}
        style={{
          backgroundColor: '#071420',
          backgroundImage:
            'radial-gradient(circle at 12% 12%, rgba(56,189,248,0.12), transparent 36%), radial-gradient(circle at 88% 82%, rgba(251,191,36,0.09), transparent 34%), radial-gradient(rgba(148,163,184,0.14) 1px, transparent 1px)',
          backgroundSize: '100% 100%, 100% 100%, 22px 22px',
        }}
      >
        <div
          className="mx-auto max-w-4xl origin-top transition-transform duration-200"
          style={{ transform: zoom === 1 ? undefined : `scale(${zoom})`, width: zoom > 1 ? `${Math.round(100 / zoom)}%` : undefined }}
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
                        <p className={`mt-3 flex items-start gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-sm leading-6 ${palette.heading}`}>
                          <Lightbulb className="mt-1 size-4 shrink-0 text-amber-300" />
                          <span className="text-slate-100/95">{cleanNote}</span>
                        </p>
                      )}

                      {/* Adaptive disappearing mini-quiz */}
                      {showExtras && hasQuiz && cq && phase !== 'done' && (
                        <div className="mt-4">
                          {(phase === 'initial' || phase === 'exiting-correct' || phase === 'exiting-wrong') && (
                            <div
                              className={`rounded-xl border border-amber-400/35 bg-amber-950/20 p-3.5 ${phase === 'exiting-correct' || phase === 'exiting-wrong' ? 'animate-quiz-exit pointer-events-none' : ''}`}
                            >
                              <p className="font-handwriting mb-2.5 text-sm font-bold text-amber-100">
                                <span className="mr-1.5" aria-hidden="true">🎯</span>
                                {cq.question}
                              </p>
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
                                      <span className="font-handwriting text-sm">{option}</span>
                                    </button>
                                  );
                                })}
                              </div>
                              {initialAnswer !== undefined && (
                                <p className={`mt-2.5 text-xs font-semibold leading-5 ${initialAnswer === cq.correctIndex ? 'text-emerald-200' : 'text-amber-200'}`}>
                                  {initialAnswer === cq.correctIndex
                                    ? `✓ ${cq.explanation || (lang === 'el' ? 'Μπράβο! Προχωράμε παρακάτω!' : 'Correct! Moving on!')}`
                                    : (cq.explanation || (lang === 'el' ? 'Κανένα πρόβλημα, ας το δούμε αλλιώς!' : 'No worries, let us look at it another way!'))}
                                </p>
                              )}
                            </div>
                          )}

                          {(phase === 'retry-quiz' || phase === 'retry-exiting') && cq.retryQuestion && (
                            <div
                              className={`space-y-2.5 rounded-xl border border-sky-400/35 bg-sky-950/25 p-3.5 animate-[whiteboard-node-in_360ms_ease-out_both] ${phase === 'retry-exiting' ? 'animate-quiz-exit pointer-events-none' : ''}`}
                            >
                              {cq.retryExplanation && (
                                <p className="font-handwriting flex items-start gap-2 rounded-lg bg-black/25 px-3 py-2 text-xs leading-5 text-sky-100">
                                  <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
                                  <span>{cq.retryExplanation}</span>
                                </p>
                              )}
                              <p className="font-handwriting text-sm font-bold text-sky-100">
                                <span className="mr-1.5" aria-hidden="true">🤔</span>
                                {cq.retryQuestion.question}
                              </p>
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
                                      <span className="font-handwriting text-sm">{option}</span>
                                    </button>
                                  );
                                })}
                              </div>
                              {retryAnswer !== undefined && (
                                <p className={`text-xs font-semibold leading-5 ${retryAnswer === cq.retryQuestion.correctIndex ? 'text-emerald-200' : 'text-amber-200'}`}>
                                  {cq.retryQuestion.explanation || (lang === 'el' ? 'Ωραία, προχωράμε στο επόμενο βήμα!' : 'Great, moving to the next step!')}
                                </p>
                              )}
                            </div>
                          )}

                          {phase === 'retry-tip' && (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-400/35 bg-sky-950/25 p-3.5 animate-[whiteboard-node-in_360ms_ease-out_both]">
                              <p className="font-handwriting flex min-w-0 flex-1 items-start gap-2 text-sm leading-6 text-sky-100">
                                <Lightbulb className="mt-1 size-4 shrink-0 text-amber-300" />
                                <span>
                                  {cq.retryExplanation || cq.explanation || (lang === 'el' ? 'Κράτα την ιδέα από το παραπάνω βήμα και προχωράμε μαζί!' : 'Keep the idea from the step above and let us continue!')}
                                </span>
                              </p>
                              <button
                                type="button"
                                onClick={() => {
                                  setQuizPhases((prev) => ({ ...prev, [index]: 'done' }));
                                  if (index < steps.length - 1 && index === revealedCount - 1) advanceToNextStep();
                                  else if (index === steps.length - 1) setIsFinished(true);
                                }}
                                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-500/20 border border-emerald-400/40 px-3 py-1.5 text-xs font-bold text-emerald-100 hover:bg-emerald-500/30 cursor-pointer"
                              >
                                <Check className="size-3.5" />
                                <span>{lang === 'el' ? 'Το κατάλαβα' : 'Got it'}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </WhiteboardRenderBoundary>

                    {/* Student-approved "Got it → Next step" CTA right inside the active card */}
                    {index === activeStepIndex && waitingForStudentApproval && (
                      <div className="mt-4 flex justify-end border-t border-white/10 pt-3 animate-[whiteboard-node-in_300ms_ease-out_both]">
                        <button
                          type="button"
                          onClick={advanceToNextStep}
                          className="font-handwriting inline-flex items-center gap-2 rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-4 py-2 text-sm font-bold text-emerald-100 shadow-sm shadow-emerald-500/15 transition-all hover:scale-[1.02] hover:bg-emerald-500/30 cursor-pointer"
                        >
                          <Check className="size-4 text-emerald-300" />
                          <span>{lang === 'el' ? 'Το κατάλαβα' : 'Got it'}</span>
                          <ArrowRight className="size-4 text-emerald-300" />
                        </button>
                      </div>
                    )}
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
                ]
              : [
                  { icon: '💡', label: 'Simpler', prompt: 'Explain the last step much more simply with an everyday analogy.' },
                  { icon: '✏️', label: 'Example', prompt: 'Give me one concrete worked example on this.' },
                  { icon: '🎨', label: 'Visual', prompt: 'Draw a visual diagram or chemical structure (molecule/reaction/diagram) showing this clearly.' },
                  { icon: '🎯', label: 'Quiz', prompt: 'Ask me a short interactive checkQuestion quiz with retryQuestion to check understanding.' },
                ]
            ).map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={isRefining}
                onClick={() => void submitInsideBoard(chip.prompt)}
                className="font-handwriting inline-flex items-center gap-1 rounded-full border border-white/15 bg-slate-950/70 px-2.5 py-1 text-[11px] font-bold text-slate-200 transition hover:border-amber-400/50 hover:bg-amber-400/10 hover:text-amber-100 disabled:opacity-40 cursor-pointer"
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

      {/* Compact icon-first footer controls */}
      <div className="space-y-2 border-t border-white/10 bg-slate-950/95 px-3 py-2.5">
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent} className="h-1.5 overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${isFinished ? 'bg-emerald-400' : 'bg-gradient-to-r from-cyan-400 to-amber-300'}`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Zoom + speed pills */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoom((current) => Math.max(0.75, Number((current - 0.1).toFixed(2))))}
              className="rounded-lg border border-white/10 p-1.5 text-slate-300 hover:border-cyan-300/50 hover:text-white cursor-pointer"
              title={lang === 'el' ? 'Σμίκρυνση' : 'Zoom out'}
              aria-label={lang === 'el' ? 'Σμίκρυνση' : 'Zoom out'}
            >
              <ZoomOut className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-[11px] tabular-nums text-slate-300 hover:border-cyan-300/50 hover:text-white cursor-pointer"
              title="100%"
            >
              <LocateFixed className="size-3" />
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((current) => Math.min(1.4, Number((current + 0.1).toFixed(2))))}
              className="rounded-lg border border-white/10 p-1.5 text-slate-300 hover:border-cyan-300/50 hover:text-white cursor-pointer"
              title={lang === 'el' ? 'Μεγέθυνση' : 'Zoom in'}
              aria-label={lang === 'el' ? 'Μεγέθυνση' : 'Zoom in'}
            >
              <ZoomIn className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={cycleSpeed}
              className="ml-1 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2 py-1 text-[11px] font-bold tabular-nums text-amber-200 hover:border-amber-300 cursor-pointer"
              title={lang === 'el' ? 'Ταχύτητα γραφής' : 'Writing speed'}
              aria-label={lang === 'el' ? 'Ταχύτητα γραφής' : 'Writing speed'}
            >
              {speedMultiplier}×
            </button>
          </div>

          {/* Playback icons */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={goPrevious}
              disabled={revealedCount <= 1}
              className="rounded-lg border border-white/15 p-2 text-slate-200 hover:border-cyan-300/50 disabled:opacity-35 cursor-pointer"
              title={lang === 'el' ? 'Προηγούμενο βήμα' : 'Previous step'}
              aria-label={lang === 'el' ? 'Προηγούμενο βήμα' : 'Previous step'}
            >
              <ChevronLeft className="size-4" />
            </button>
            <button
              type="button"
              onClick={togglePlayPause}
              disabled={steps.length === 0}
              className="rounded-lg border border-cyan-300/40 bg-cyan-400/15 p-2 text-cyan-100 hover:bg-cyan-400/25 disabled:opacity-35 cursor-pointer"
              title={isFinished ? (lang === 'el' ? 'Από την αρχή' : 'Restart') : isPlaying ? (lang === 'el' ? 'Παύση' : 'Pause') : (lang === 'el' ? 'Συνέχεια' : 'Play')}
              aria-label={isFinished ? (lang === 'el' ? 'Από την αρχή' : 'Restart') : isPlaying ? (lang === 'el' ? 'Παύση' : 'Pause') : (lang === 'el' ? 'Συνέχεια' : 'Play')}
            >
              {isPlaying ? <Pause className="size-4" /> : <Play className="size-4" />}
            </button>
            <button
              type="button"
              onClick={goNext}
              disabled={steps.length === 0 || (revealedCount >= steps.length && completedSteps.has(activeStepIndex))}
              className="rounded-lg border border-white/15 p-2 text-slate-200 hover:border-cyan-300/50 disabled:opacity-35 cursor-pointer"
              title={lang === 'el' ? 'Επόμενο βήμα' : 'Next step'}
              aria-label={lang === 'el' ? 'Επόμενο βήμα' : 'Next step'}
            >
              <ChevronRight className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => setAutoAdvance((enabled) => !enabled)}
              aria-pressed={autoAdvance}
              className={`rounded-lg border p-2 transition-colors cursor-pointer ${autoAdvance ? 'border-amber-300/60 bg-amber-400/20 text-amber-200' : 'border-white/15 text-slate-400 hover:border-amber-300/40 hover:text-amber-200'}`}
              title={autoAdvance ? (lang === 'el' ? 'Αυτόματη μετάβαση: ΕΝΕΡΓΗ' : 'Auto-advance: ON') : (lang === 'el' ? 'Αυτόματη μετάβαση: ΑΝΕΝΕΡΓΗ (περιμένει έγκριση)' : 'Auto-advance: OFF (waits for you)')}
              aria-label={lang === 'el' ? 'Αυτόματη μετάβαση' : 'Auto-advance'}
            >
              <FastForward className="size-4" />
            </button>
            <button
              type="button"
              onClick={replayBoard}
              disabled={steps.length === 0}
              className="rounded-lg border border-white/15 p-2 text-slate-200 hover:border-amber-300/50 disabled:opacity-35 cursor-pointer"
              title={lang === 'el' ? 'Επανάληψη' : 'Replay'}
              aria-label={lang === 'el' ? 'Επανάληψη' : 'Replay'}
            >
              <RotateCcw className="size-4" />
            </button>
            <button
              type="button"
              onClick={revealAll}
              disabled={steps.length === 0 || isFinished}
              className="rounded-lg border border-white/15 p-2 text-emerald-200 hover:border-emerald-300/50 disabled:opacity-35 cursor-pointer"
              title={lang === 'el' ? 'Εμφάνιση όλων' : 'Show all'}
              aria-label={lang === 'el' ? 'Εμφάνιση όλων' : 'Show all'}
            >
              <ListChecks className="size-4" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
