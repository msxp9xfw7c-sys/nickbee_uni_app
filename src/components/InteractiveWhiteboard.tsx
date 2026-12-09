import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import MarkdownContent from '../lib/MarkdownContent';
import type { AppTheme } from '../types';
import type { InteractiveWhiteboardData, InteractiveWhiteboardStep } from '../utils/interactiveWhiteboardParser';

interface InteractiveWhiteboardProps {
  board: InteractiveWhiteboardData;
  currentTheme: AppTheme;
  lang: 'el' | 'en';
  isActive?: boolean;
  onActiveStepChange?: (step: InteractiveWhiteboardStep, index: number) => void;
}

export const InteractiveWhiteboard: React.FC<InteractiveWhiteboardProps> = ({ board, currentTheme, lang, isActive = true, onActiveStepChange }) => {
  const [stepIndex, setStepIndex] = useState(0);
  const [replayKey, setReplayKey] = useState(0);
  const [typedBoard, setTypedBoard] = useState('');
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [hasGreekVoice, setHasGreekVoice] = useState(true);
  const playRef = useRef(true);
  const mutedRef = useRef(false);
  const writingDoneRef = useRef(false);
  const speechDoneRef = useRef(false);
  const writingTimerRef = useRef<number | null>(null);
  const advanceTimerRef = useRef<number | null>(null);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const sessionRef = useRef(0);
  const activeStep = board.steps[stepIndex];
  const activeBoardCharacters = Array.from(activeStep.board);

  const clearPlaybackTimers = useCallback(() => {
    if (writingTimerRef.current !== null) window.clearInterval(writingTimerRef.current);
    if (advanceTimerRef.current !== null) window.clearTimeout(advanceTimerRef.current);
    writingTimerRef.current = null;
    advanceTimerRef.current = null;
  }, []);

  const scheduleAdvance = useCallback((session: number) => {
    if (!playRef.current || !writingDoneRef.current || !speechDoneRef.current || advanceTimerRef.current !== null) return;
    advanceTimerRef.current = window.setTimeout(() => {
      if (session !== sessionRef.current) return;
      advanceTimerRef.current = null;
      if (stepIndex + 1 < board.steps.length) {
        setStepIndex((current) => current + 1);
      } else {
        playRef.current = false;
        setIsPlaying(false);
      }
    }, 3000);
  }, [board.steps.length, stepIndex]);

  useEffect(() => {
    if (isActive) onActiveStepChange?.(activeStep, stepIndex);
  }, [activeStep, isActive, onActiveStepChange, stepIndex]);

  useEffect(() => {
    const session = sessionRef.current + 1;
    sessionRef.current = session;
    clearPlaybackTimers();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    utteranceRef.current = null;
    playRef.current = isPlaying;
    if (!isActive) {
      playRef.current = false;
      return () => {
        clearPlaybackTimers();
        if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      };
    }
    writingDoneRef.current = activeBoardCharacters.length === 0;
    speechDoneRef.current = true;
    setTypedBoard('');
    setHasGreekVoice(false);
    if (!isPlaying) {
      setTypedBoard(activeStep.board);
      writingDoneRef.current = true;
      speechDoneRef.current = true;
      return () => {
        clearPlaybackTimers();
        if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      };
    }

    let cursor = 0;
    let voiceWaitTimer: number | null = null;
    let voicesChangedListener: (() => void) | null = null;
    const cleanupVoiceWait = () => {
      if (voiceWaitTimer !== null) window.clearTimeout(voiceWaitTimer);
      voiceWaitTimer = null;
      if (voicesChangedListener && 'speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener('voiceschanged', voicesChangedListener);
        voicesChangedListener = null;
      }
    };

    if (activeBoardCharacters.length === 0) scheduleAdvance(session);
    else {
      writingTimerRef.current = window.setInterval(() => {
        if (!playRef.current || session !== sessionRef.current) return;
        cursor += 1;
        setTypedBoard(activeBoardCharacters.slice(0, cursor).join(''));
        if (cursor >= activeBoardCharacters.length) {
          writingDoneRef.current = true;
          if (writingTimerRef.current !== null) window.clearInterval(writingTimerRef.current);
          writingTimerRef.current = null;
          scheduleAdvance(session);
        }
      }, 24);
    }

    if (!mutedRef.current && 'speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      speechDoneRef.current = false;
      const startSpeech = () => {
        if (session !== sessionRef.current) return;
        const greekVoice = synth.getVoices().find((voice) => voice.lang.toLowerCase().startsWith('el'));
        if (!greekVoice) {
          if (synth.getVoices().length > 0) {
            cleanupVoiceWait();
            speechDoneRef.current = true;
            scheduleAdvance(session);
          }
          return;
        }
        cleanupVoiceWait();
        setHasGreekVoice(true);
        speechDoneRef.current = false;
        const utterance = new SpeechSynthesisUtterance(activeStep.speech);
        utterance.lang = 'el-GR';
        utterance.voice = greekVoice;
        utterance.onend = () => {
          if (session !== sessionRef.current) return;
          speechDoneRef.current = true;
          scheduleAdvance(session);
        };
        utterance.onerror = () => {
          if (session !== sessionRef.current) return;
          speechDoneRef.current = true;
          scheduleAdvance(session);
        };
        utteranceRef.current = utterance;
        synth.speak(utterance);
        if (!playRef.current) synth.pause();
      };

      startSpeech();
      if (!speechDoneRef.current && !utteranceRef.current) {
        voicesChangedListener = startSpeech;
        synth.addEventListener('voiceschanged', voicesChangedListener);
        voiceWaitTimer = window.setTimeout(() => {
          cleanupVoiceWait();
          if (session !== sessionRef.current || utteranceRef.current) return;
          speechDoneRef.current = true;
          scheduleAdvance(session);
        }, 1500);
      }
    } else {
      speechDoneRef.current = true;
      scheduleAdvance(session);
    }

    return () => {
      cleanupVoiceWait();
      clearPlaybackTimers();
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      utteranceRef.current = null;
    };
  }, [activeStep.board, activeStep.speech, clearPlaybackTimers, isActive, replayKey, scheduleAdvance]);

  useEffect(() => {
    playRef.current = isPlaying && isActive;
    if ('speechSynthesis' in window) {
      if (!isActive) window.speechSynthesis.cancel();
      else if (isPlaying) window.speechSynthesis.resume();
      else window.speechSynthesis.pause();
    }
    if (isPlaying && isActive && writingDoneRef.current && speechDoneRef.current) scheduleAdvance(sessionRef.current);
    if ((!isPlaying || !isActive) && advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, [isActive, isPlaying, scheduleAdvance]);

  useEffect(() => () => {
    clearPlaybackTimers();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, [clearPlaybackTimers]);

  const moveToStep = (nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= board.steps.length) return;
    playRef.current = true;
    setIsPlaying(true);
    setStepIndex(nextIndex);
  };

  const repeatStep = () => {
    playRef.current = true;
    setIsPlaying(true);
    setReplayKey((key) => key + 1);
  };

  const toggleMute = () => {
    const mute = !isMuted;
    mutedRef.current = mute;
    setIsMuted(mute);
    if (mute && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      speechDoneRef.current = true;
      scheduleAdvance(sessionRef.current);
    }
  };

  return (
    <section className={`overflow-hidden rounded-2xl border ${currentTheme.classes.borderPrimary} bg-slate-950 text-slate-100 shadow-xl`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cyan-300">{lang === 'el' ? 'Διαδραστικός πίνακας' : 'Interactive whiteboard'}</p>
          <h3 className="truncate text-sm font-bold text-white">{board.title}</h3>
        </div>
        <span className="text-[11px] text-slate-400">{lang === 'el' ? `Βήμα ${stepIndex + 1} από ${board.steps.length}` : `Step ${stepIndex + 1} of ${board.steps.length}`}</span>
      </header>

      <div className="space-y-4 p-3 sm:p-5">
        <div className="relative min-h-64 overflow-hidden rounded-xl border border-emerald-200/20 bg-[radial-gradient(ellipse_at_center,_rgba(15,50,43,0.88),_rgba(2,12,16,0.98))] p-5 shadow-inner sm:min-h-80 sm:p-7">
          <div className="pointer-events-none absolute inset-0 opacity-[0.08] [background-image:linear-gradient(rgba(148,163,184,.35)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,.35)_1px,transparent_1px)] [background-size:28px_28px]" />
          <div className="relative min-h-52 whitespace-pre-wrap font-mono text-lg leading-9 text-emerald-50 [text-shadow:0_0_8px_rgba(167,243,208,.18)] sm:min-h-64 sm:text-xl">
            <MarkdownContent>{typedBoard}</MarkdownContent>
            {isActive && isPlaying && Array.from(typedBoard).length < activeBoardCharacters.length && <span className="ml-1 inline-block h-5 w-0.5 animate-pulse bg-emerald-200 align-middle" />}
          </div>
          {activeStep.emphasis.length > 0 && (
            <div className="relative mt-4 flex flex-wrap gap-2" aria-label={lang === 'el' ? 'Σημεία έμφασης' : 'Key emphasis'}>
              {activeStep.emphasis.map((term, index) => (
                <span key={`${term}-${index}`} className="rounded-md border-b-2 border-yellow-200/80 bg-yellow-300/15 px-2 py-1 text-sm font-bold text-yellow-100 shadow-[0_0_14px_rgba(250,204,21,0.14)] underline decoration-yellow-200/80 decoration-2 underline-offset-4">
                  <MarkdownContent>{term}</MarkdownContent>
                </span>
              ))}
            </div>
          )}
          {activeStep.simplifications.length > 0 && (
            <div className="relative mt-4 grid gap-2 sm:grid-cols-2" aria-label={lang === 'el' ? 'Απλοποιήσεις' : 'Simplifications'}>
              {activeStep.simplifications.map((change, index) => (
                <div key={`${change.from}-${index}`} className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-sm">
                  <span className="text-rose-200 line-through decoration-rose-400 decoration-2"><MarkdownContent>{change.from}</MarkdownContent></span>
                  <span aria-hidden="true" className="text-cyan-300">→</span>
                  <span className="font-bold text-emerald-200"><MarkdownContent>{change.to}</MarkdownContent></span>
                </div>
              ))}
            </div>
          )}
          {activeStep.diagram && Array.from(typedBoard).length >= activeBoardCharacters.length && (
            <div className="relative mt-4 rounded-lg border border-cyan-300/20 bg-slate-950/70 p-3" aria-label={lang === 'el' ? 'Σχεδιάγραμμα βήματος' : 'Step diagram'}>
              <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-cyan-200">{lang === 'el' ? 'Σχεδιάγραμμα' : 'Diagram'}</div>
              <div className="space-y-2 border-l-2 border-cyan-300/40 pl-3">
                {activeStep.diagram.nodes.map((node) => (
                  <div key={node.id} style={{ marginInlineStart: `${node.level * 1.25}rem` }} className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md border border-cyan-200/25 bg-cyan-400/10 px-2.5 py-1 text-sm font-semibold text-cyan-50">
                      <MarkdownContent>{node.label}</MarkdownContent>
                    </span>
                    {activeStep.diagram?.links.filter((link) => link.from === node.id).map((link) => (
                      <span key={`${link.from}-${link.to}`} className="text-[11px] text-slate-300">
                        → {link.label || activeStep.diagram?.nodes.find((item) => item.id === link.to)?.label}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div aria-live="polite" className="rounded-xl border border-cyan-300/15 bg-cyan-950/20 p-3">
          <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-cyan-200">{lang === 'el' ? 'Εκφώνηση' : 'Spoken explanation'}</p>
          <p className="text-sm leading-6 text-slate-200">{activeStep.speech}</p>
          {activeStep.note && <div className="mt-2 border-t border-white/10 pt-2 text-xs leading-5 text-slate-400"><MarkdownContent>{activeStep.note}</MarkdownContent></div>}
          {!hasGreekVoice && !isMuted && <p className="mt-2 text-[11px] text-amber-200/70">{lang === 'el' ? 'Δεν βρέθηκε ελληνική φωνή· συνεχίζεται η οπτική παρουσίαση.' : 'No Greek voice was found; visual playback continues.'}</p>}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>{lang === 'el' ? `Βήμα ${stepIndex + 1} από ${board.steps.length}` : `Step ${stepIndex + 1} of ${board.steps.length}`}</span>
            <span>{Math.round(((stepIndex + 1) / board.steps.length) * 100)}%</span>
          </div>
          <div role="progressbar" aria-valuemin={1} aria-valuemax={board.steps.length} aria-valuenow={stepIndex + 1} className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div className="h-full rounded-full bg-cyan-300 transition-[width] duration-300" style={{ width: `${((stepIndex + 1) / board.steps.length) * 100}%` }} />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" onClick={() => moveToStep(stepIndex - 1)} disabled={stepIndex === 0} aria-label={lang === 'el' ? 'Προηγούμενο βήμα' : 'Previous step'} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 hover:border-cyan-300/50 disabled:opacity-40">{lang === 'el' ? 'Πίσω' : 'Previous'}</button>
          <button type="button" onClick={() => setIsPlaying((playing) => !playing)} aria-pressed={isPlaying} className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-300/30 bg-cyan-300/10 px-3 py-2 text-xs font-bold text-cyan-100 hover:bg-cyan-300/20">
            {isPlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            {isPlaying ? (lang === 'el' ? 'Παύση' : 'Pause') : (lang === 'el' ? 'Συνέχεια' : 'Continue')}
          </button>
          <button type="button" onClick={repeatStep} aria-label={lang === 'el' ? 'Επανάληψη βήματος' : 'Repeat step'} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 hover:border-cyan-300/50">
            <RotateCcw className="size-3.5" />{lang === 'el' ? 'Επανάληψη' : 'Replay'}
          </button>
          <button type="button" onClick={() => moveToStep(stepIndex + 1)} disabled={stepIndex === board.steps.length - 1} aria-label={lang === 'el' ? 'Επόμενο βήμα' : 'Next step'} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 hover:border-cyan-300/50 disabled:opacity-40">{lang === 'el' ? 'Μπροστά' : 'Next'}</button>
          <button type="button" onClick={toggleMute} aria-pressed={isMuted} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-slate-200 hover:border-cyan-300/50">
            {isMuted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
            {isMuted ? (lang === 'el' ? 'Σίγαση' : 'Muted') : (lang === 'el' ? 'Ήχος' : 'Sound')}
          </button>
        </div>
      </div>
    </section>
  );
};
