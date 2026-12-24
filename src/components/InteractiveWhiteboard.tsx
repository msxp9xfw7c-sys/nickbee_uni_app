import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Pause, PenLine, Play, RotateCcw, Volume2, VolumeX, ZoomIn, ZoomOut, LocateFixed } from 'lucide-react';
import MarkdownContent from '../lib/MarkdownContent';
import { prepareMarkdown } from '../lib/markdown';
import type { AppTheme } from '../types';
import type { InteractiveWhiteboardData, InteractiveWhiteboardStep } from '../utils/interactiveWhiteboardParser';

interface InteractiveWhiteboardProps {
  board: InteractiveWhiteboardData;
  currentTheme: AppTheme;
  lang: 'el' | 'en';
  isActive?: boolean;
  onActiveStepChange?: (step: InteractiveWhiteboardStep, index: number) => void;
}

const CARD_WIDTH = 470;
const CANVAS_WIDTH = 1360;
const ROW_GAP = 520;
const VOICES = {
  nestoras: 'el-GR-NestorasNeural',
  athina: 'el-GR-AthinaNeural',
} as const;
const emphasisStyles = [
  'font-bold text-yellow-100 underline decoration-yellow-300 decoration-2 underline-offset-4',
  'font-bold text-cyan-100 underline decoration-cyan-300 decoration-2 underline-offset-4',
  'font-bold text-emerald-100 underline decoration-emerald-300 decoration-2 underline-offset-4',
  'font-bold text-pink-100 underline decoration-pink-300 decoration-2 underline-offset-4',
];
const highlightStyles = {
  emerald: { badge: 'font-bold text-emerald-100 underline decoration-emerald-300 decoration-2 underline-offset-4', svg: '#34d399' },
  sky: { badge: 'font-bold text-sky-100 underline decoration-sky-300 decoration-2 underline-offset-4', svg: '#38bdf8' },
  amber: { badge: 'font-bold text-amber-100 underline decoration-amber-300 decoration-2 underline-offset-4', svg: '#fbbf24' },
  rose: { badge: 'font-bold text-rose-100 underline decoration-rose-300 decoration-2 underline-offset-4', svg: '#fb7185' },
} as const;
const answerBadgeStyles = [
  'bg-sky-300/15 text-sky-100',
  'bg-emerald-300/15 text-emerald-100',
  'bg-amber-300/15 text-amber-100',
  'bg-pink-300/15 text-pink-100',
];

function getHighlightStyle(color: unknown) {
  if (color === 'emerald') return highlightStyles.emerald;
  if (color === 'amber') return highlightStyles.amber;
  if (color === 'rose') return highlightStyles.rose;
  return highlightStyles.sky;
}

function cleanBoardText(text: string): string {
  try {
    if (typeof text !== 'string') return '';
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
      .replace(/\\\\+n(?=\s|[Α-Ωα-ωA-Za-z])/g, '\n');
    const removableLabel = /^(?:#{1,6}\s*)?(?:ΘΕΜΑ\s*[1-4]|Κεντρική\s+ιδέα|Τύπος\s*\/\s*Κανόνας|Αιτιολόγηση\s+βημάτων)\s*[:：\-–—]?\s*/i;
    const askChatLabel = /^\s*(?:#{1,6}\s*)?ΡΩΤΗΣΕ\s+ΤΟ\s+CHAT\s+ΓΙΑ\s+ΑΥΤΟ\s+ΤΟ\s+ΕΡΓΑΛΕΙΟ\b/i;
    const lines = normalizedText
      .split(/\r?\n/)
      .filter((line) => !askChatLabel.test(line))
      .map((line) => line.replace(removableLabel, '').trim())
      .filter(Boolean);
    return [...new Set(lines)].join('\n').trim();
  } catch (error) {
    console.error('Could not parse whiteboard text:', error);
    return '';
  }
}

function safePrepareBoardText(text: string, fallback: string): string {
  try {
    return prepareMarkdown(cleanBoardText(text) || fallback);
  } catch (error) {
    console.error('Could not prepare whiteboard text:', error);
    return fallback;
  }
}

class WhiteboardRenderBoundary extends React.Component<
  { children: React.ReactNode; fallback: string },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error('Could not render whiteboard step:', error);
  }

  render() {
    return this.state.hasError ? <p className="text-sm text-slate-300">{this.props.fallback}</p> : this.props.children;
  }
}

function prepareSpeechText(text: string): string {
  return text
    .replace(/Δ([A-Za-z])/g, 'δέλτα $1')
    .replace(/(^|[^\p{L}\p{N}_])Δ(?=$|[^\p{L}\p{N}_])/gu, '$1δέλτα')
    .replace(/Δέλτα/g, 'δέλτα');
}

function getStepZone(step: InteractiveWhiteboardStep, index: number, total: number) {
  if (step.zone) return step.zone;
  if (index === 0) return 'header';
  if (index === total - 1) return 'bottom-summary';
  return (step.visual?.type && step.visual.type !== 'none') || step.diagram ? 'left-visual' : 'right-math';
}

function getStepPosition(index: number, step: InteractiveWhiteboardStep, steps: InteractiveWhiteboardStep[]) {
  const zone = getStepZone(step, index, steps.length);
  const row = steps.slice(0, index).filter((previous, previousIndex) => getStepZone(previous, previousIndex, steps.length) === zone).length;
  if (zone === 'header') return { x: 90, y: 70 + row * 150, width: CANVAS_WIDTH - 180, zone };
  if (zone === 'left-visual') return { x: 90, y: 230 + row * ROW_GAP, width: CARD_WIDTH, zone };
  if (zone === 'right-math') return { x: 720, y: 230 + row * ROW_GAP, width: CARD_WIDTH, zone };
  return { x: 90, y: 880 + row * ROW_GAP, width: CANVAS_WIDTH - 180, zone };
}

function WhiteboardVisual({ step, id, lang }: { step: InteractiveWhiteboardStep; id: string; lang: 'el' | 'en' }) {
  try {
  const visual = step.visual;
  if ((!visual || visual.type === 'none') && !step.diagram) return null;

  if (visual?.type === 'triangle' && visual.triangle) {
    const triangle = visual.triangle;
    const oppositeColor = triangle.opposite?.color || '#38bdf8';
    const adjacentColor = triangle.adjacent?.color || '#34d399';
    const hypotenuseColor = triangle.hypotenuse?.color || '#fbbf24';
    return (
      <svg viewBox="0 0 460 280" className="w-full" role="img" aria-label={lang === 'el' ? 'Γεωμετρικό σχήμα' : 'Geometry diagram'}>
        {triangle.contextScene === 'tree-shadow' && (
          <g stroke="#86efac" strokeWidth="3" fill="none">
            <path d="M25 242H430M48 242V110M15 130L48 88L81 130Z" />
            <circle cx="380" cy="50" r="20" fill="#fbbf24" stroke="none" />
            <path d="M65 120L300 242" stroke="#fbbf24" strokeDasharray="7 7" />
          </g>
        )}
        {triangle.contextScene === 'ramp' && <path d="M28 245H420L95 70Z" fill="#0f172a" stroke="#94a3b8" strokeWidth="2" />}
        <path d="M80 55V220H370Z" fill="rgba(15,23,42,.35)" stroke="#94a3b8" strokeWidth="2" />
        {triangle.rightAngle && <path d="M80 220V190H110" fill="none" stroke="#e2e8f0" strokeWidth="2" />}
        <path d="M80 68V220" stroke={oppositeColor} strokeWidth="5" />
        <path d="M80 220H370" stroke={adjacentColor} strokeWidth="5" />
        <path d="M80 68L370 220" stroke={hypotenuseColor} strokeWidth="5" />
        <path d="M334 220A36 36 0 0 0 339 204" fill="none" stroke="#f8fafc" strokeWidth="2" />
        <text x="345" y="205" fill="#f8fafc" fontSize="18">{triangle.angleLabel || 'θ'}</text>
        <text x="55" y="145" fill={oppositeColor} fontSize="15" fontWeight="700">{triangle.opposite?.label || (lang === 'el' ? 'απέναντι' : 'opposite')}</text>
        <text x="195" y="245" fill={adjacentColor} fontSize="15" fontWeight="700">{triangle.adjacent?.label || (lang === 'el' ? 'προσκειμένη' : 'adjacent')}</text>
        <text x="210" y="122" fill={hypotenuseColor} fontSize="15" fontWeight="700">{triangle.hypotenuse?.label || (lang === 'el' ? 'υποτείνουσα' : 'hypotenuse')}</text>
      </svg>
    );
  }

  if (visual?.type === 'bars' && visual.bars) {
    const total = Math.min(24, Math.max(1, Math.floor(Number(visual.bars.total) || 1)));
    const filled = Math.min(total, Math.max(0, Math.floor(Number(visual.bars.filled) || 0)));
    const { label, color } = visual.bars;
    const segmentWidth = 390 / total;
    return (
      <svg viewBox="0 0 440 115" className="w-full" role="img" aria-label={lang === 'el' ? 'Ράβδος κλάσματος' : 'Fraction bar'}>
        {Array.from({ length: total }, (_, index) => (
          <rect key={index} x={24 + index * segmentWidth} y="30" width={segmentWidth - 2} height="48" rx="4" fill={index < filled ? color || '#38bdf8' : '#1e293b'} stroke="#94a3b8" strokeWidth="1" />
        ))}
        <text x="24" y="101" fill="#e2e8f0" fontSize="15">{label || `${filled}/${total}`}</text>
      </svg>
    );
  }

  const allNodes: Array<{ id: string; label: string; color?: string }> = visual?.type === 'diagram'
    ? visual.nodes || []
    : (step.diagram?.nodes || []).map((node) => ({ id: node.id, label: node.label }));
  const nodes = allNodes.slice(0, 24);
  const allEdges = visual?.type === 'diagram'
    ? visual.edges || []
    : (step.diagram?.links || []).map((link) => ({ from: link.from, to: link.to, label: link.label }));
  const edges = allEdges.slice(0, 64);
  if (nodes.length === 0) return null;
  const positioned = nodes.map((node, index) => ({
    node,
    x: 70 + (index % 3) * 145,
    y: 42 + Math.floor(index / 3) * 76,
  }));
  const height = Math.max(130, Math.ceil(positioned.length / 3) * 76 + 35);
  return (
    <svg viewBox={`0 0 460 ${height}`} className="w-full" role="img" aria-label={lang === 'el' ? 'Διάγραμμα εννοιών' : 'Concept diagram'}>
      <defs><marker id={`flow-arrow-${id}`} markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto"><path d="M1 1.5L7 4.5L1 7.5" fill="none" stroke="#8bd8ce" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></marker></defs>
      {edges.map((edge, index) => {
        const from = positioned.find(({ node }) => node.id === edge.from);
        const to = positioned.find(({ node }) => node.id === edge.to);
        if (!from || !to) return null;
        const direction = to.x >= from.x ? 1 : -1;
        const startX = from.x + direction * 52;
        const endX = to.x - direction * 52;
        const middleX = (startX + endX) / 2;
        return (
          <g key={`${edge.from}-${edge.to}-${index}`}>
            <path d={`M ${startX} ${from.y} C ${middleX} ${from.y - 28}, ${middleX} ${to.y + 28}, ${endX} ${to.y}`} fill="none" stroke="#8bd8ce" strokeWidth="2.5" strokeLinecap="round" markerEnd={`url(#flow-arrow-${id})`} />
            {edge.label && <text x={middleX} y={(from.y + to.y) / 2 - 8} textAnchor="middle" fill="#cbd5e1" fontSize="9">{edge.label}</text>}
          </g>
        );
      })}
      {positioned.map(({ node, x, y }, index) => (
        <g key={node.id} style={{ animation: `whiteboard-node-in 420ms ease-out ${Math.min(index * 70, 700)}ms both` }}>
          <text x={x} y={y + 4} textAnchor="middle" fill={node.color || (index % 2 ? '#a5d9ef' : '#b5e5c4')} fontSize="12" fontWeight="600">{typeof node.label === 'string' ? (node.label.length > 17 ? `${node.label.slice(0, 16)}…` : node.label) : 'Έννοια'}</text>
          <path d={`M ${x - 40} ${y + 14} Q ${x} ${y + 19 + (index % 2 ? 2 : -2)} ${x + 40} ${y + 14}`} fill="none" stroke={node.color || '#f6d995'} strokeOpacity=".8" strokeWidth="2" strokeLinecap="round" />
        </g>
      ))}
    </svg>
  );
  } catch (error) {
    console.error('Could not render whiteboard visual:', error);
    return <p className="mt-2 text-sm text-slate-300">{lang === 'el' ? 'Το σχήμα δεν είναι διαθέσιμο.' : 'This visual is unavailable.'}</p>;
  }
}

function hashText(text: string): string {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0;
  }
  return `${text.length}:${hash}`;
}

function tokenizeForTypewriter(text: string): string[] {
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
    const remaining = text.slice(index);
    const chunk = remaining.match(/^(?:\s+|[^\s$]+(?:\s+|$))/)?.[0] || text[index];
    tokens.push(chunk);
    index += chunk.length;
  }
  return tokens;
}

export const InteractiveWhiteboard: React.FC<InteractiveWhiteboardProps> = ({
  board,
  currentTheme,
  lang,
  isActive = true,
  onActiveStepChange,
}) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [replayKey, setReplayKey] = useState(0);
  const [typedBoard, setTypedBoard] = useState('');
  const [completedSteps, setCompletedSteps] = useState<Set<number>>(() => new Set());
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [voice, setVoice] = useState<keyof typeof VOICES>('athina');
  const [speechRate, setSpeechRate] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 24, y: 20 });
  const [isDragging, setIsDragging] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [checkAnswers, setCheckAnswers] = useState<Record<number, number>>({});
  const playRef = useRef(true);
  const mutedRef = useRef(false);
  const speechRateRef = useRef(1);
  const writingDoneRef = useRef(false);
  const speechDoneRef = useRef(false);
  const writingTimerRef = useRef<number | null>(null);
  const advanceTimerRef = useRef<number | null>(null);
  const speechWatchdogRef = useRef<number | null>(null);
  const voicesWaitTimerRef = useRef<number | null>(null);
  // Stable IDs of blocks whose typing already finished. They stay complete for good.
  const typedOnceRef = useRef<Set<string>>(new Set());
  // Text already typed for the current block, so polling or a re-render can resume instead of restart.
  const typedTextRef = useRef('');
  const typedBlockRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const sessionRef = useRef(0);
  const viewportRef = useRef<HTMLDivElement>(null);
  const activeStepElementRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const panRef = useRef(pan);
  const checkAnsweredRef = useRef(false);
  const checkAnswersRef = useRef<Record<number, number>>({});
  const diagramId = useId().replace(/:/g, '');
  const steps = useMemo(
    () => Array.isArray(board?.steps)
      ? board.steps.filter((step): step is InteractiveWhiteboardStep => Boolean(step && typeof step === 'object'))
      : [],
    [board?.steps],
  );
  const stepCount = Math.max(steps.length, 1);
  const currentStepIndex = Math.min(stepIndex, Math.max(steps.length - 1, 0));
  const activeStep = steps[currentStepIndex] ?? steps[0];
  const activeBoardText = typeof activeStep?.board === 'string'
    ? activeStep.board
    : (lang === 'el' ? 'Δεν υπάρχουν αρκετά στοιχεία για αυτό το βήμα.' : 'There is not enough information for this step.');
  const activeSpeech = typeof activeStep?.speech === 'string' ? activeStep.speech : '';
  const boardTitle = typeof board?.title === 'string' ? board.title : (lang === 'el' ? 'Μάθημα' : 'Lesson');
  const fallbackStepText = lang === 'el' ? 'Δεν υπάρχουν αρκετά στοιχεία για αυτό το βήμα.' : 'There is not enough information for this step.';
  const preprocessedBoard = safePrepareBoardText(activeBoardText, fallbackStepText);
  const tokenizedBoard = useMemo(() => tokenizeForTypewriter(preprocessedBoard), [preprocessedBoard]);
  // The block key ignores the text, so a growing stream keeps the same block identity.
  const blockKey = `${boardTitle}#${currentStepIndex}`;
  const stepId = `${blockKey}:${hashText(activeBoardText)}`;
  const stepsRef = useRef(steps);
  const stepIndexRef = useRef(stepIndex);
  const isPlayingRef = useRef(isPlaying);
  stepsRef.current = steps;
  stepIndexRef.current = stepIndex;
  isPlayingRef.current = isPlaying;
  if (typedBlockRef.current !== blockKey) {
    typedBlockRef.current = blockKey;
    typedTextRef.current = '';
  }

  const clearPlaybackTimers = useCallback(() => {
    if (writingTimerRef.current !== null) window.clearInterval(writingTimerRef.current);
    if (advanceTimerRef.current !== null) window.clearTimeout(advanceTimerRef.current);
    if (speechWatchdogRef.current !== null) window.clearTimeout(speechWatchdogRef.current);
    if (voicesWaitTimerRef.current !== null) window.clearTimeout(voicesWaitTimerRef.current);
    writingTimerRef.current = null;
    advanceTimerRef.current = null;
    speechWatchdogRef.current = null;
    voicesWaitTimerRef.current = null;
  }, []);

  const stopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.onplay = null;
      audioRef.current.onpause = null;
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (utteranceRef.current) {
      utteranceRef.current.onend = null;
      utteranceRef.current.onerror = null;
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    utteranceRef.current = null;
  }, []);

  // Read steps and the index from refs so this callback stays stable between renders.
  const scheduleAdvance = useCallback((session: number) => {
    if (!playRef.current || !writingDoneRef.current || !speechDoneRef.current || advanceTimerRef.current !== null) return;
    const currentSteps = stepsRef.current;
    const index = stepIndexRef.current;
    // An unanswered question must not freeze the board. Move on after 20s.
    const waitsForAnswer = Boolean(currentSteps[index]?.checkQuestion && !checkAnsweredRef.current);
    advanceTimerRef.current = window.setTimeout(() => {
      if (session !== sessionRef.current) return;
      advanceTimerRef.current = null;
      stopAudio();
      if (index + 1 < currentSteps.length) {
        setStepIndex((current) => current + 1);
      } else {
        playRef.current = false;
        setIsPlaying(false);
      }
    }, waitsForAnswer ? 20_000 : 1200);
  }, [stopAudio]);

  const centerOnStep = useCallback((index: number, currentZoom = zoom) => {
    const viewport = viewportRef.current;
    if (!viewport || !steps[index]) return;
    const position = getStepPosition(index, steps[index], steps);
    if (position.zone === 'header') {
      const nextPan = { x: 24, y: 20 };
      panRef.current = nextPan;
      setPan(nextPan);
      return;
    }
    const activeStepElement = activeStepElementRef.current;
    const centerX = activeStepElement?.offsetWidth
      ? activeStepElement.offsetLeft + activeStepElement.offsetWidth / 2
      : position.x + position.width / 2;
    const centerY = activeStepElement?.offsetHeight
      ? activeStepElement.offsetTop + activeStepElement.offsetHeight / 2
      : position.y + 190;
    const nextPan = {
      x: viewport.clientWidth / 2 - centerX * currentZoom,
      y: viewport.clientHeight / 2 - centerY * currentZoom,
    };
    panRef.current = nextPan;
    setPan(nextPan);
  }, [steps, zoom]);

  useEffect(() => {
    if (isActive && activeStep) onActiveStepChange?.(activeStep, currentStepIndex);
  }, [activeStep, currentStepIndex, isActive, onActiveStepChange]);

  useEffect(() => {
    if (!isActive) return;
    const frame = window.requestAnimationFrame(() => centerOnStep(stepIndex));
    return () => window.cancelAnimationFrame(frame);
  }, [centerOnStep, isActive, isFullscreen, stepIndex]);

  useEffect(() => {
    if (!isActive || !completedSteps.has(stepIndex)) return;
    const frame = window.requestAnimationFrame(() => centerOnStep(stepIndex));
    return () => window.cancelAnimationFrame(frame);
  }, [centerOnStep, completedSteps, isActive, stepIndex]);

  useEffect(() => {
    const controller = new AbortController();
    const session = sessionRef.current + 1;
    sessionRef.current = session;
    checkAnsweredRef.current = checkAnswersRef.current[stepIndex] !== undefined;
    clearPlaybackTimers();
    stopAudio();
    playRef.current = isPlaying && isActive;
    if (!isActive) {
      playRef.current = false;
      return () => {
        controller.abort();
        clearPlaybackTimers();
        stopAudio();
      };
    }

    writingDoneRef.current = tokenizedBoard.length === 0;
    speechDoneRef.current = true;

    // Each block types once. A re-render, a poll or a stream update must not restart it.
    const alreadyTyped = typedOnceRef.current.has(blockKey) || !isPlayingRef.current;
    if (alreadyTyped) {
      if (tokenizedBoard.length > 0) typedOnceRef.current.add(blockKey);
      typedTextRef.current = preprocessedBoard;
      setTypedBoard(preprocessedBoard);
      writingDoneRef.current = true;
      setCompletedSteps((current) => (current.has(stepIndex) ? current : new Set(current).add(stepIndex)));
    } else {
      // Resume a typing run that a re-render interrupted, instead of starting from zero.
      const previousText = typedTextRef.current;
      const canResume = previousText.length > 0 && preprocessedBoard.startsWith(previousText);
      let cursor = 0;
      if (canResume) {
        let joined = '';
        while (cursor < tokenizedBoard.length && joined.length < previousText.length) {
          joined += tokenizedBoard[cursor];
          cursor += 1;
        }
        setTypedBoard(previousText);
      } else {
        typedTextRef.current = '';
        setTypedBoard('');
      }
      setCompletedSteps((current) => {
        if (!current.has(stepIndex)) return current;
        const next = new Set(current);
        next.delete(stepIndex);
        return next;
      });

      writingTimerRef.current = window.setInterval(() => {
        if (!playRef.current || session !== sessionRef.current) return;
        cursor += 1;
        const nextText = tokenizedBoard.slice(0, cursor).join('');
        typedTextRef.current = nextText;
        setTypedBoard(nextText);
        if (cursor >= tokenizedBoard.length) {
          writingDoneRef.current = true;
          typedOnceRef.current.add(blockKey);
          typedTextRef.current = preprocessedBoard;
          setCompletedSteps((current) => (current.has(stepIndex) ? current : new Set(current).add(stepIndex)));
          if (writingTimerRef.current !== null) window.clearInterval(writingTimerRef.current);
          writingTimerRef.current = null;
          scheduleAdvance(session);
        }
      }, 32);
    }

    if (mutedRef.current || !activeSpeech.trim()) {
      speechDoneRef.current = true;
      scheduleAdvance(session);
    } else {
      speechDoneRef.current = false;
      const speechText = prepareSpeechText(activeSpeech);
      let waitedForVoices = false;
      const fallbackToBrowserSpeech = () => {
        if (controller.signal.aborted || session !== sessionRef.current) return;
        if (mutedRef.current) {
          speechDoneRef.current = true;
          scheduleAdvance(session);
          return;
        }
        if (!('speechSynthesis' in window)) {
          speechDoneRef.current = true;
          scheduleAdvance(session);
          return;
        }
        // Voices can load a moment later. Wait 1.2s, then move on without speech.
        if (window.speechSynthesis.getVoices().length === 0) {
          if (!waitedForVoices) {
            waitedForVoices = true;
            voicesWaitTimerRef.current = window.setTimeout(() => {
              voicesWaitTimerRef.current = null;
              if (controller.signal.aborted || session !== sessionRef.current) return;
              fallbackToBrowserSpeech();
            }, 1200);
            return;
          }
          speechDoneRef.current = true;
          scheduleAdvance(session);
          return;
        }
        const utterance = new SpeechSynthesisUtterance(speechText);
        utterance.lang = 'el-GR';
        utterance.rate = speechRateRef.current;
        utterance.onboundary = (event) => {
          if (controller.signal.aborted || session !== sessionRef.current) return;
          if (typeof event.charIndex !== 'number') return;
          const nextText = speechText.slice(0, Math.max(0, event.charIndex));
          const visibleLength = Math.min(preprocessedBoard.length, nextText.length);
          setTypedBoard(preprocessedBoard.slice(0, visibleLength));
        };
        utterance.onend = () => {
          if (controller.signal.aborted || session !== sessionRef.current) return;
          if (speechWatchdogRef.current !== null) window.clearTimeout(speechWatchdogRef.current);
          speechWatchdogRef.current = null;
          setTypedBoard(preprocessedBoard);
          writingDoneRef.current = true;
          speechDoneRef.current = true;
          typedOnceRef.current.add(blockKey);
          typedTextRef.current = preprocessedBoard;
          scheduleAdvance(session);
        };
        utterance.onerror = () => {
          if (controller.signal.aborted || session !== sessionRef.current) return;
          if (speechWatchdogRef.current !== null) window.clearTimeout(speechWatchdogRef.current);
          speechWatchdogRef.current = null;
          speechDoneRef.current = true;
          scheduleAdvance(session);
        };
        utteranceRef.current = utterance;
        window.speechSynthesis.speak(utterance);
        speechWatchdogRef.current = window.setTimeout(() => {
          if (controller.signal.aborted || session !== sessionRef.current) return;
          setTypedBoard(preprocessedBoard);
          writingDoneRef.current = true;
          speechDoneRef.current = true;
          typedOnceRef.current.add(blockKey);
          typedTextRef.current = preprocessedBoard;
          speechWatchdogRef.current = null;
          scheduleAdvance(session);
        }, 18_000);
        if (!playRef.current) window.speechSynthesis.pause();
      };
      fallbackToBrowserSpeech();
    }

    return () => {
      controller.abort();
      clearPlaybackTimers();
      stopAudio();
    };
    // Deps hold only content of this block. Play state, steps and voice change without a restart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeBoardText,
    activeSpeech,
    blockKey,
    clearPlaybackTimers,
    isActive,
    preprocessedBoard,
    replayKey,
    scheduleAdvance,
    stepId,
    stepIndex,
    stopAudio,
    tokenizedBoard,
  ]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    playRef.current = isPlaying && isActive;
    if (!isActive) {
      stopAudio();
    } else if (isPlaying) {
      if (audioRef.current) void audioRef.current.play().catch((error: unknown) => console.error('Could not resume whiteboard audio:', error));
      if (utteranceRef.current && 'speechSynthesis' in window) window.speechSynthesis.resume();
    } else {
      audioRef.current?.pause();
      if ('speechSynthesis' in window) window.speechSynthesis.pause();
    }
    if (isPlaying && isActive && writingDoneRef.current && speechDoneRef.current) scheduleAdvance(sessionRef.current);
    if ((!isPlaying || !isActive) && advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, [isActive, isPlaying, scheduleAdvance, stopAudio]);

  useEffect(() => {
    speechRateRef.current = speechRate;
    if (audioRef.current) audioRef.current.playbackRate = speechRate;
    if (utteranceRef.current) utteranceRef.current.rate = speechRate;
  }, [speechRate]);

  useEffect(() => () => {
    clearPlaybackTimers();
    stopAudio();
  }, [clearPlaybackTimers, stopAudio]);

  const moveToStep = (nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= steps.length) return;
    sessionRef.current += 1;
    clearPlaybackTimers();
    stopAudio();
    playRef.current = isPlaying && isActive;
    setStepIndex(nextIndex);
  };

  const repeatStep = () => {
    sessionRef.current += 1;
    clearPlaybackTimers();
    stopAudio();
    playRef.current = true;
    setIsPlaying(true);
    setReplayKey((key) => key + 1);
  };

  const toggleMute = () => {
    const mute = !isMuted;
    mutedRef.current = mute;
    setIsMuted(mute);
    if (mute) {
      stopAudio();
      speechDoneRef.current = true;
      scheduleAdvance(sessionRef.current);
    } else if (isPlaying) {
      repeatStep();
    }
  };

  const answerCheckQuestion = (optionIndex: number) => {
    if (checkAnswersRef.current[stepIndex] !== undefined) return;
    checkAnsweredRef.current = true;
    checkAnswersRef.current[stepIndex] = optionIndex;
    setCheckAnswers((answers) => ({ ...answers, [stepIndex]: optionIndex }));
    scheduleAdvance(sessionRef.current);
  };

  const changeZoom = (change: number) => {
    setZoom((current) => Math.min(1.6, Math.max(0.45, Number((current + change).toFixed(2)))));
  };

  const resetView = () => {
    setZoom(1);
    centerOnStep(stepIndex, 1);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, a, input, select, textarea, [data-no-pan]')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, panX: panRef.current.x, panY: panRef.current.y };
    setIsDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const nextPan = {
      x: dragRef.current.panX + event.clientX - dragRef.current.x,
      y: dragRef.current.panY + event.clientY - dragRef.current.y,
    };
    panRef.current = nextPan;
    setPan(nextPan);
  };

  const stopDragging = () => {
    dragRef.current = null;
    setIsDragging(false);
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const viewport = viewportRef.current;
    if (!viewport) return;
    const bounds = viewport.getBoundingClientRect();
    const pointerX = event.clientX - bounds.left;
    const pointerY = event.clientY - bounds.top;
    const factor = event.deltaY < 0 ? 1.08 : 1 / 1.08;
    const nextZoom = Math.min(1.6, Math.max(0.45, Number((zoom * factor).toFixed(2))));
    const ratio = nextZoom / zoom;
    const nextPan = {
      x: pointerX - (pointerX - pan.x) * ratio,
      y: pointerY - (pointerY - pan.y) * ratio,
    };
    panRef.current = nextPan;
    setPan(nextPan);
    setZoom(nextZoom);
  };

  const activePosition = activeStep
    ? getStepPosition(currentStepIndex, activeStep, steps)
    : { x: 90, y: 70, width: CANVAS_WIDTH - 180, zone: 'header' as const };
  const penX = activePosition.x + activePosition.width - 30;
  const penY = activePosition.y + 92 + Math.min(typedBoard.split('\n').length - 1, 5) * 28;
  const visibleSteps = steps
    .map((step, index) => ({ step, index }))
    .filter(({ index }) => index === stepIndex);

  return (
    <section className={`flex min-h-0 flex-col overflow-hidden border ${currentTheme.classes.borderPrimary} bg-slate-950 text-slate-100 shadow-xl ${isFullscreen ? 'fixed inset-0 z-50 h-screen w-screen rounded-none border-0' : 'rounded-2xl'}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cyan-300">{lang === 'el' ? 'Άπειρος διαδραστικός πίνακας' : 'Infinite interactive whiteboard'}</p>
          <h3 className="truncate text-sm font-bold text-white">{boardTitle}</h3>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-slate-400">{lang === 'el' ? `Βήμα ${currentStepIndex + 1} από ${stepCount}` : `Step ${currentStepIndex + 1} of ${stepCount}`}</span>
          <button type="button" onClick={() => setIsFullscreen((full) => !full)} className="inline-flex items-center gap-1 rounded-lg border border-cyan-300/30 px-2 py-1.5 text-[10px] text-cyan-100 hover:bg-cyan-300/10" aria-label={isFullscreen ? (lang === 'el' ? 'Επαναφορά πίνακα' : 'Restore whiteboard') : (lang === 'el' ? 'Μεγέθυνση πίνακα' : 'Expand whiteboard')}>
            {isFullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
            {isFullscreen ? (lang === 'el' ? 'Επαναφορά' : 'Restore') : (lang === 'el' ? 'Μεγέθυνση' : 'Expand')}
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => changeZoom(-0.15)} className="rounded-lg border border-white/15 p-2 text-slate-200 hover:border-cyan-300/50" aria-label={lang === 'el' ? 'Σμίκρυνση πίνακα' : 'Zoom out'}><ZoomOut className="size-4" /></button>
          <span className="min-w-12 text-center text-xs tabular-nums text-slate-300">{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => changeZoom(0.15)} className="rounded-lg border border-white/15 p-2 text-slate-200 hover:border-cyan-300/50" aria-label={lang === 'el' ? 'Μεγέθυνση πίνακα' : 'Zoom in'}><ZoomIn className="size-4" /></button>
          <button type="button" onClick={resetView} className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-2 text-xs text-slate-200 hover:border-cyan-300/50"><LocateFixed className="size-3.5" />100%</button>
          <span className="hidden text-[10px] text-slate-500 sm:inline">{lang === 'el' ? 'Σύρε για μετακίνηση' : 'Drag to pan'}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[10px] text-slate-400">
            {lang === 'el' ? 'Φωνή' : 'Voice'}
            <select value={voice} onChange={(event) => setVoice(event.target.value as keyof typeof VOICES)} className="rounded-md border border-white/15 bg-slate-900 px-2 py-1.5 text-xs text-slate-200">
              <option value="athina">Αθηνά · el-GR</option>
              <option value="nestoras">Νέστορας · el-GR</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[10px] text-slate-400">
            {lang === 'el' ? 'Ταχύτητα' : 'Speed'}
            <select value={speechRate} onChange={(event) => setSpeechRate(Number(event.target.value))} className="rounded-md border border-white/15 bg-slate-900 px-2 py-1.5 text-xs text-slate-200">
              <option value="0.75">0.75×</option>
              <option value="0.9">0.9×</option>
              <option value="1">1×</option>
              <option value="1.1">1.1×</option>
              <option value="1.25">1.25×</option>
            </select>
          </label>
        </div>
      </div>

      <div
        ref={viewportRef}
        role="region"
        aria-label={lang === 'el' ? 'Μετακινήσιμος καμβάς πίνακα' : 'Pannable whiteboard canvas'}
        className={`relative touch-none overflow-hidden border border-emerald-200/20 ${isFullscreen ? 'min-h-0 flex-1' : 'h-[min(66vh,720px)] min-h-90 shrink-0 rounded-xl'} ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        style={{
          backgroundColor: '#081827',
          backgroundImage: 'radial-gradient(ellipse at 50% 20%, rgba(56,189,248,.16), transparent 42%), radial-gradient(ellipse at 85% 85%, rgba(52,211,153,.10), transparent 38%), linear-gradient(145deg, #0b1f30 0%, #071521 58%, #0a1824 100%)',
          backgroundSize: '100% 100%, 100% 100%, 100% 100%',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={stopDragging}
        onPointerCancel={stopDragging}
        onLostPointerCapture={stopDragging}
        onWheel={handleWheel}
      >
        <div
          className={`absolute left-0 top-0 ${isDragging ? '' : 'transition-transform duration-500 ease-out'}`}
          style={{
            width: `${CANVAS_WIDTH}px`,
            height: `${Math.max(1200, ...steps.map((step, index) => {
              const position = getStepPosition(index, step, steps);
              return position.y + 460;
            }))}px`,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: 'top left',
          }}
        >
          {steps.length === 0 && (
            <p className="absolute left-22.5 top-22.5 max-w-2xl text-base text-slate-200">
              {lang === 'el' ? 'Δεν υπάρχουν αρκετά στοιχεία για αυτό το μάθημα.' : 'There is not enough information for this lesson.'}
            </p>
          )}
          {visibleSteps.map(({ step, index }) => {
            const isCurrent = index === stepIndex;
            const boardText = cleanBoardText(step.board) || fallbackStepText;
            const stepText = isCurrent ? typedBoard : safePrepareBoardText(boardText, fallbackStepText);
            const boardLines = new Set(boardText.split('\n').map((line) => line.toLocaleLowerCase()));
            const stepNote = cleanBoardText(step.note)
              .split('\n')
              .filter((line) => !boardLines.has(line.toLocaleLowerCase()))
              .join('\n');
            const position = getStepPosition(index, step, steps);
            const hasVisual = Boolean((step.visual && step.visual.type !== 'none') || step.diagram);
            const visualStarted = !isCurrent || completedSteps.has(index) || !isPlaying ||
              tokenizedBoard.length === 0 || typedBoard.length >= tokenizedBoard.length * 0.25;
            const selectedAnswer = checkAnswers[index];
            return (
              <article
                key={`${index}-${step.board}`}
                className="absolute"
                ref={isCurrent ? activeStepElementRef : undefined}
                style={{ left: position.x, top: position.y, width: position.width }}
              >
                <WhiteboardRenderBoundary fallback={lang === 'el' ? 'Αυτό το βήμα δεν μπορεί να εμφανιστεί.' : 'This step could not be displayed.'}>
                <div className="whitespace-pre-wrap font-mono text-lg font-semibold leading-8 text-emerald-50 sm:text-xl sm:leading-9 [text-shadow:0_0_8px_rgba(167,243,208,.18)]">
                  <MarkdownContent>{stepText}</MarkdownContent>
                  {isCurrent && isActive && isPlaying && Array.from(typedBoard).length < tokenizedBoard.length && <span className="ml-1 inline-block h-5 w-0.5 animate-pulse bg-emerald-200 align-middle" />}
                </div>
                {Array.isArray(step.highlights) && step.highlights.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1" aria-label={lang === 'el' ? 'Χρωματισμένες έννοιες' : 'Color highlights'}>
                    {step.highlights.map((highlight, highlightIndex) => (
                      <span key={`${highlight?.text}-${highlightIndex}`} className={`text-sm ${getHighlightStyle(highlight?.color).badge}`}>
                        <MarkdownContent>{typeof highlight?.text === 'string' ? highlight.text : ''}</MarkdownContent>
                      </span>
                    ))}
                  </div>
                )}
                {Array.isArray(step.emphasis) && step.emphasis.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1" aria-label={lang === 'el' ? 'Σημεία έμφασης' : 'Key emphasis'}>
                    {step.emphasis.map((term, emphasisIndex) => (
                      <span key={`${term}-${emphasisIndex}`} className={`text-sm ${emphasisStyles[emphasisIndex % emphasisStyles.length]}`}>
                        <MarkdownContent>{typeof term === 'string' ? term : ''}</MarkdownContent>
                      </span>
                    ))}
                  </div>
                )}
                {Array.isArray(step.simplifications) && step.simplifications.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1" aria-label={lang === 'el' ? 'Απλοποιήσεις' : 'Simplifications'}>
                    {step.simplifications.map((change, changeIndex) => (
                      <div key={`${change?.from}-${changeIndex}`} className="flex items-center gap-2 text-sm">
                        <span className="text-rose-200 line-through decoration-rose-400 decoration-2"><MarkdownContent>{typeof change?.from === 'string' ? change.from : ''}</MarkdownContent></span>
                        <span aria-hidden="true" className="text-cyan-300">→</span>
                        <span className="font-bold text-emerald-200"><MarkdownContent>{typeof change?.to === 'string' ? change.to : ''}</MarkdownContent></span>
                      </div>
                    ))}
                  </div>
                )}
                {stepNote && (
                  <p className="mt-2 text-sm font-semibold leading-6 text-amber-100/90">
                    <span className="mr-1 text-amber-200">{lang === 'el' ? 'Με απλά λόγια:' : 'In simple terms:'}</span>
                    <MarkdownContent>{stepNote}</MarkdownContent>
                  </p>
                )}
                {hasVisual && visualStarted && (
                  <div className="mt-3 animate-[whiteboard-node-in_420ms_ease-out_both]">
                    <WhiteboardVisual step={step} id={`${diagramId}-${index}`} lang={lang} />
                  </div>
                )}
                {step.checkQuestion && typeof step.checkQuestion.question === 'string' && Array.isArray(step.checkQuestion.options) && (
                  <div className="mt-4 max-w-2xl">
                    <p className="mb-2 text-sm font-bold text-sky-100">
                      <span className="mr-1 text-sky-200">{lang === 'el' ? 'Μικρή ερώτηση:' : 'Quick question:'}</span>
                      {step.checkQuestion.question}
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {step.checkQuestion.options.map((option, optionIndex) => {
                        const isCorrect = optionIndex === step.checkQuestion?.correctIndex;
                        const isSelected = selectedAnswer === optionIndex;
                        const resultClass = selectedAnswer === undefined
                          ? 'text-slate-200 hover:text-sky-200'
                          : isCorrect
                            ? 'font-bold text-emerald-200'
                            : isSelected
                              ? 'font-bold text-orange-200'
                              : 'text-slate-500';
                        const answerLabel = ['A', 'B', 'Γ', 'Δ'][optionIndex] ?? `${optionIndex + 1}`;
                        return (
                          <button
                            key={`${optionIndex}-${option}`}
                            type="button"
                            onClick={() => answerCheckQuestion(optionIndex)}
                            disabled={selectedAnswer !== undefined}
                            className={`flex items-center gap-2 rounded-full px-3 py-2 text-left text-xs transition-colors disabled:cursor-default ${resultClass} ${selectedAnswer === optionIndex && isCorrect ? 'bg-emerald-400/15' : selectedAnswer === optionIndex ? 'bg-orange-400/15' : 'hover:bg-white/5'}`}
                          >
                            <span className={`flex size-6 shrink-0 items-center justify-center rounded-full font-bold ${answerBadgeStyles[optionIndex % answerBadgeStyles.length]}`}>{answerLabel}</span>
                            {typeof option === 'string' ? option : ''}
                          </button>
                        );
                      })}
                    </div>
                    {selectedAnswer !== undefined && (
                      <p className={`mt-3 text-xs leading-5 ${selectedAnswer === step.checkQuestion.correctIndex ? 'text-emerald-200' : 'text-orange-200'}`}>
                        {typeof step.checkQuestion.explanation === 'string' && step.checkQuestion.explanation
                          ? step.checkQuestion.explanation
                          : selectedAnswer === step.checkQuestion.correctIndex
                            ? (lang === 'el' ? 'Μπράβο! Αυτή είναι η σωστή επιλογή.' : 'Well done! That is the correct choice.')
                            : (lang === 'el' ? 'Καλή προσπάθεια! Δες ξανά τον κανόνα και δοκίμασε το παράδειγμα.' : 'Good try! Review the rule and try the example again.')}
                      </p>
                    )}
                  </div>
                )}
                </WhiteboardRenderBoundary>
              </article>
            );
          })}
          <div
            className="pointer-events-none absolute z-20 flex items-center gap-1.5 text-[10px] font-semibold text-cyan-100 drop-shadow transition-transform duration-300 ease-out"
            style={{ transform: `translate(${penX}px, ${penY}px)` }}
            aria-hidden="true"
          >
            <PenLine className="size-4 text-cyan-300" />
            <span className="rounded-full border border-cyan-300/30 bg-slate-950/85 px-2 py-1">Nickbee AI</span>
          </div>
        </div>
      </div>

      <style>{'@keyframes whiteboard-node-in { from { opacity: 0; transform: scale(.85); } to { opacity: 1; transform: scale(1); } }'}</style>

      <div className="space-y-2 border-t border-white/10 px-3 py-3">
        <div className="flex items-center justify-between text-[11px] text-slate-400">
          <span>{lang === 'el' ? `Βήμα ${currentStepIndex + 1} από ${stepCount}` : `Step ${currentStepIndex + 1} of ${stepCount}`}</span>
          <span>{Math.round(((currentStepIndex + 1) / stepCount) * 100)}%</span>
        </div>
        <div role="progressbar" aria-valuemin={1} aria-valuemax={stepCount} aria-valuenow={currentStepIndex + 1} className="h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-cyan-300 transition-[width] duration-300" style={{ width: `${((currentStepIndex + 1) / stepCount) * 100}%` }} />
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" onClick={() => moveToStep(stepIndex - 1)} disabled={stepIndex === 0} aria-label={lang === 'el' ? 'Προηγούμενο βήμα' : 'Previous step'} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 hover:border-cyan-300/50 disabled:opacity-40">{lang === 'el' ? 'Πίσω' : 'Previous'}</button>
          <button type="button" onClick={() => setIsPlaying((playing) => !playing)} aria-pressed={isPlaying} className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-300/30 bg-cyan-300/10 px-3 py-2 text-xs font-bold text-cyan-100 hover:bg-cyan-300/20">
            {isPlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            {isPlaying ? (lang === 'el' ? 'Παύση' : 'Pause') : (lang === 'el' ? 'Συνέχεια' : 'Continue')}
          </button>
          <button type="button" onClick={repeatStep} aria-label={lang === 'el' ? 'Επανάληψη βήματος' : 'Repeat step'} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 hover:border-cyan-300/50"><RotateCcw className="size-3.5" />{lang === 'el' ? 'Επανάληψη' : 'Replay'}</button>
          <button type="button" onClick={() => moveToStep(currentStepIndex + 1)} disabled={steps.length === 0 || currentStepIndex === steps.length - 1} aria-label={lang === 'el' ? 'Επόμενο βήμα' : 'Next step'} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 hover:border-cyan-300/50 disabled:opacity-40">{lang === 'el' ? 'Μπροστά' : 'Next'}</button>
          <button type="button" onClick={toggleMute} aria-pressed={isMuted} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 hover:border-cyan-300/50">
            {isMuted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
            {isMuted ? (lang === 'el' ? 'Σίγαση' : 'Muted') : (lang === 'el' ? 'Ήχος' : 'Sound')}
          </button>
        </div>
      </div>
    </section>
  );
};
