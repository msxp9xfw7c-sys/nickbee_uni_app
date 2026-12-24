import React, { useState, useRef } from 'react';
import {
  Send,
  Paperclip,
  X,
  Lock,
  Globe,
  FileText,
  Music,
  Video,
  GraduationCap,
  Sparkles,
  Award,
  AlertTriangle,
  BookOpen,
  Camera,
  Download,
  FileText as NotesIcon,
  Mic,
  Save,
} from 'lucide-react';
import { MultimodalAttachment, AppTheme, StudyMode } from '../types';

interface InputBarProps {
  onSendMessage: (text: string, attachments?: MultimodalAttachment[], mode?: StudyMode) => void;
  onSaveAndEncrypt: () => void;
  onOpenUniversityHub?: () => void;
  isGenerating: boolean;
  isOnline: boolean;
  useSearchGrounding: boolean;
  setUseSearchGrounding: (v: boolean) => void;
  studyMode: StudyMode;
  onStudyModeChange: (mode: StudyMode) => void;
  interactiveBoardEnabled: boolean;
  onInteractiveBoardChange: (enabled: boolean) => void;
  lang: 'el' | 'en';
  currentTheme: AppTheme;
  chatScale: number;
  onChatScaleChange: (next: number) => void;
  editText?: string | null;
  onSubmitEdit?: (text: string) => void;
  onCancelEdit?: () => void;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const STUDY_MODE_LABELS: Record<StudyMode, { el: string; en: string }> = {
  general: { el: 'Γενικά', en: 'General' },
  math_physics: { el: 'Ασκήσεις', en: 'Math & Physics' },
  whiteboard: { el: 'Πίνακας', en: 'Whiteboard' },
  vision: { el: 'Φωτογραφία', en: 'Photo analysis' },
  quiz: { el: 'Κουίζ', en: 'Quiz' },
  code: { el: 'Κώδικας', en: 'Coding' },
};

async function compressImageFile(file: File): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number }> {
  const sourceUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Η εικόνα δεν μπόρεσε να διαβαστεί.'));
    reader.readAsDataURL(file);
  });

  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error('Η εικόνα δεν υποστηρίζεται.'));
    element.src = sourceUrl;
  });

  const maxDimension = 1600;
  const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) return { dataUrl: sourceUrl, mimeType: file.type, sizeBytes: file.size };
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const outputType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outputType, 0.82));
  if (!blob) return { dataUrl: sourceUrl, mimeType: file.type, sizeBytes: file.size };
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Η συμπιεσμένη εικόνα δεν μπόρεσε να διαβαστεί.'));
    reader.readAsDataURL(blob);
  });
  return { dataUrl, mimeType: outputType, sizeBytes: blob.size };
}

export const InputBar: React.FC<InputBarProps> = ({
  onSendMessage,
  onSaveAndEncrypt,
  onOpenUniversityHub,
  isGenerating,
  isOnline,
  useSearchGrounding,
  setUseSearchGrounding,
  studyMode,
  onStudyModeChange,
  interactiveBoardEnabled,
  onInteractiveBoardChange,
  lang,
  currentTheme,
  chatScale,
  onChatScaleChange,
  editText,
  onSubmitEdit,
  onCancelEdit,
}) => {
  const [inputText, setInputText] = useState('');
  const [attachments, setAttachments] = useState<MultimodalAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState('');
  const [isCompactViewport, setIsCompactViewport] = useState(() => window.matchMedia('(max-width: 639px)').matches);
  const [isListening, setIsListening] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState(() => localStorage.getItem('nickbee-local-notes') || '');
  const [notesSaved, setNotesSaved] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  React.useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 639px)');
    const updateViewport = () => setIsCompactViewport(mediaQuery.matches);
    mediaQuery.addEventListener('change', updateViewport);
    return () => mediaQuery.removeEventListener('change', updateViewport);
  }, []);

  React.useEffect(() => {
    if (editText !== undefined && editText !== null) setInputText(editText);
  }, [editText]);

  React.useEffect(() => () => {
    const recognition = recognitionRef.current;
    if (recognition) {
      recognition.onend = null;
      recognition.onerror = null;
      recognition.stop();
    }
  }, []);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setAttachmentError('');
    void Promise.all(Array.from(files).slice(0, 8).map(async (file) => {
      if (file.size > 25 * 1024 * 1024) {
        throw new Error('Το αρχείο είναι μεγαλύτερο από 25 MB.');
      }
      if (file.type.startsWith('image/')) {
        const processed = await compressImageFile(file);
        const base64Data = processed.dataUrl.split(',')[1];
        if (!base64Data) throw new Error('Η εικόνα δεν μπόρεσε να προετοιμαστεί.');
        return {
          name: file.name,
          mimeType: processed.mimeType,
          dataBase64: base64Data,
          sizeBytes: processed.sizeBytes,
          previewUrl: processed.dataUrl,
        } satisfies MultimodalAttachment;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Το αρχείο δεν μπόρεσε να διαβαστεί.'));
        reader.readAsDataURL(file);
      });
      const base64Data = dataUrl.split(',')[1];
      if (!base64Data) throw new Error('Το αρχείο δεν μπόρεσε να προετοιμαστεί.');
      return {
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataBase64: base64Data,
        sizeBytes: file.size,
      } satisfies MultimodalAttachment;
    })).then((processedAttachments) => {
      setAttachments((prev) => [...prev, ...processedAttachments].slice(0, 8));
    }).catch((error: unknown) => {
      setAttachmentError(error instanceof Error ? error.message : 'Δεν ήταν δυνατή η φόρτωση του αρχείου.');
    });

    e.target.value = '';
  };

  const handleRemoveAttachment = (idx: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleClearAllAttachments = () => {
    setAttachments([]);
  };

  const toggleVoiceInput = () => {
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
      setIsListening(false);
      return;
    }
    const speechWindow = window as Window & {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      window.alert(lang === 'el' ? 'Η φωνητική εισαγωγή δεν υποστηρίζεται σε αυτό το πρόγραμμα περιήγησης.' : 'Voice input is not supported in this browser.');
      return;
    }
    const recognition = new Recognition();
    recognition.lang = lang === 'el' ? 'el-GR' : 'en-US';
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript;
      if (transcript) setInputText((current) => `${current}${current.trim() ? ' ' : ''}${transcript}`);
    };
    recognition.onerror = () => setIsListening(false);
    recognition.onend = () => {
      recognitionRef.current = null;
      setIsListening(false);
    };
    recognitionRef.current = recognition;
    setIsListening(true);
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      window.alert(lang === 'el' ? 'Δεν ήταν δυνατή η έναρξη της φωνητικής εισαγωγής.' : 'Voice input could not be started.');
    }
  };

  const saveNotes = () => {
    localStorage.setItem('nickbee-local-notes', notes);
    setNotesSaved(true);
    window.setTimeout(() => setNotesSaved(false), 1800);
  };

  const exportNotes = () => {
    const url = URL.createObjectURL(new Blob([notes], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'nickbee-study-notes.txt';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSubmit = (e?: React.FormEvent, overrideText?: string, modeOverride?: StudyMode) => {
    if (e) e.preventDefault();
    const textToSend = overrideText !== undefined ? overrideText : inputText;
    const trimmed = textToSend.trim();

    if (!trimmed && attachments.length === 0) return;

    if (trimmed.toLowerCase() === 'upload') {
      fileInputRef.current?.click();
      setInputText('');
      return;
    }

    if (trimmed.toLowerCase() === 'save' || trimmed.toLowerCase() === 'exit' || trimmed.toLowerCase() === 'quit') {
      onSaveAndEncrypt();
      setInputText('');
      return;
    }

    if (editText !== undefined && editText !== null && onSubmitEdit) {
      onSubmitEdit(trimmed);
    } else {
      onSendMessage(trimmed, attachments.length > 0 ? attachments : undefined, modeOverride || studyMode);
    }
    setInputText('');
    setAttachments([]);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div
      className={`w-full shrink-0 border-t ${currentTheme.classes.borderPrimary} ${currentTheme.classes.bgPanel} backdrop-blur-md p-2.5 sm:p-4 font-mono`}
      style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))' }}
    >
      <div className="w-full max-w-3xl mx-auto space-y-2 sm:space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="study-mode" className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
            {lang === 'el' ? 'Λειτουργία' : 'Mode'}
          </label>
          <select
            id="study-mode"
            value={studyMode}
            onChange={(event) => onStudyModeChange(event.target.value as StudyMode)}
            className="min-w-0 max-w-full rounded-lg border border-amber-500/30 bg-slate-950 px-2.5 py-1.5 text-xs text-amber-100 outline-none focus:border-amber-300"
            aria-label={lang === 'el' ? 'Επιλογή λειτουργίας μελέτης' : 'Select study mode'}
          >
            {(Object.keys(STUDY_MODE_LABELS) as StudyMode[]).map((mode) => (
              <option key={mode} value={mode}>{lang === 'el' ? STUDY_MODE_LABELS[mode].el : STUDY_MODE_LABELS[mode].en}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              const enabled = !interactiveBoardEnabled;
              onInteractiveBoardChange(enabled);
              onStudyModeChange(enabled ? 'whiteboard' : studyMode === 'whiteboard' ? 'general' : studyMode);
            }}
            aria-pressed={interactiveBoardEnabled}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] transition ${interactiveBoardEnabled ? 'border-cyan-300/50 bg-cyan-300/10 text-cyan-100' : 'border-white/10 text-slate-300 hover:border-cyan-300/40 hover:text-cyan-100'}`}
            title={lang === 'el' ? 'Δομημένος πίνακας με εκφώνηση και αυτόματη αναπαραγωγή' : 'Structured board with spoken explanation and automatic playback'}
          >
            <BookOpen className="h-3.5 w-3.5" />
            {lang === 'el' ? 'Πίνακας Βήμα-Βήμα' : 'Step-by-step board'}
          </button>
          <button type="button" onClick={() => setNotesOpen((open) => !open)} className="ml-auto inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1.5 text-[11px] text-slate-300 hover:border-amber-400/50 hover:text-amber-100" aria-expanded={notesOpen}>
            <NotesIcon className="h-3.5 w-3.5" />{lang === 'el' ? 'Σημειώσεις' : 'Notes'}
          </button>
        </div>
        {notesOpen && (
          <section aria-label={lang === 'el' ? 'Τοπικές σημειώσεις' : 'Local notes'} className="space-y-2 rounded-xl border border-amber-500/20 bg-black/20 p-2.5">
            <label htmlFor="local-study-notes" className="sr-only">{lang === 'el' ? 'Τοπικές σημειώσεις μελέτης' : 'Local study notes'}</label>
            <textarea id="local-study-notes" value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} placeholder={lang === 'el' ? 'Οι σημειώσεις αποθηκεύονται μόνο σε αυτή τη συσκευή…' : 'Notes are stored only on this device…'} className="w-full resize-y rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-amber-400/50" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={saveNotes} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-200 hover:border-emerald-400/50"><Save className="h-3.5 w-3.5" />{notesSaved ? (lang === 'el' ? 'Αποθηκεύτηκαν' : 'Saved') : (lang === 'el' ? 'Αποθήκευση' : 'Save')}</button>
              <button type="button" onClick={exportNotes} disabled={!notes} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-200 hover:border-amber-400/50 disabled:opacity-40"><Download className="h-3.5 w-3.5" />{lang === 'el' ? 'Εξαγωγή .txt' : 'Export .txt'}</button>
            </div>
          </section>
        )}
        {attachmentError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
            {attachmentError}
          </div>
        )}

        {/* Multi-Attachment preview banner */}
        {attachments.length > 0 && (
          <div className={`p-2.5 rounded-xl ${currentTheme.classes.badgeBg} border ${currentTheme.classes.borderPrimary} animate-fade-in text-xs space-y-2`}>
            <div className="flex items-center justify-between">
              <span className="font-bold text-white flex items-center gap-1.5">
                <GraduationCap className="w-4 h-4 text-amber-400" />
                <span>
                  {attachments.length === 1
                    ? lang === 'el' ? '1 Συνημμένο Αρχείο / Ύλη' : '1 Attached File / Syllabus'
                    : lang === 'el' ? `${attachments.length} Φωτογραφίες / Αρχεία Ύλης` : `${attachments.length} Attached Files / Syllabus`}
                </span>
              </span>
              <button
                type="button"
                onClick={handleClearAllAttachments}
                className="text-[11px] text-rose-400 hover:text-rose-300 underline cursor-pointer"
              >
                {lang === 'el' ? 'Αφαίρεση όλων' : 'Clear all'}
              </button>
            </div>

            {/* Thumbnail horizontal scroll row */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {attachments.map((att, idx) => (
                <div
                  key={idx}
                  className="relative group shrink-0 w-24 p-1.5 rounded-lg bg-black/40 border border-white/10 flex flex-col items-center text-center"
                >
                  {att.mimeType.startsWith('image/') ? (
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="w-full h-12 object-cover rounded border border-white/10 mb-1"
                    />
                  ) : att.mimeType.startsWith('audio/') ? (
                    <div className="w-full h-12 bg-amber-500/20 text-amber-400 flex items-center justify-center rounded mb-1">
                      <Music className="w-4 h-4" />
                    </div>
                  ) : att.mimeType.startsWith('video/') ? (
                    <div className="w-full h-12 bg-amber-500/20 text-amber-400 flex items-center justify-center rounded mb-1">
                      <Video className="w-4 h-4" />
                    </div>
                  ) : (
                    <div className="w-full h-12 bg-amber-500/20 text-amber-400 flex items-center justify-center rounded mb-1">
                      <FileText className="w-4 h-4" />
                    </div>
                  )}

                  <span className="text-[10px] text-slate-300 truncate w-full font-mono">
                    {att.name}
                  </span>

                  <button
                    type="button"
                    onClick={() => handleRemoveAttachment(idx)}
                    className="absolute -top-1 -right-1 p-0.5 rounded-full bg-black text-rose-400 hover:bg-rose-600 hover:text-white border border-white/20"
                    title="Αφαίρεση"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>

            {/* Quick Action Chips for attached syllabus */}
            <div className="pt-1 flex flex-wrap items-center gap-1.5 border-t border-white/10">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                {lang === 'el' ? 'Άμεση Ενέργεια:' : 'Quick Action:'}
              </span>
              <button
                type="button"
                onClick={() =>
                  handleSubmit(
                    undefined,
                    'Κάνε επανάληψη πάνω στις συνημμένες φωτογραφίες και δημιούργησε για μένα ένα διαδραστικό κουίζ 10 ερωτήσεων με τέσσερις επιλογές και απαντήσεις με εξηγήσεις.',
                    'quiz'
                  )
                }
                className="px-2 py-0.5 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-[11px] flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Award className="w-3 h-3" />
                <span>{lang === 'el' ? '🎯 Φτιάξε Quiz 10 Ερωτήσεων' : '🎯 Generate 10-Q Quiz'}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  handleSubmit(
                    undefined,
                    'Παρακαλώ μελέτησε τις συνημμένες φωτογραφίες της ύλης και φτιάξε μου μια πλήρη σύνοψη εξαμήνου (Cheat Sheet) και τα βασικά SOS θέματα εξετάσεων.'
                  )
                }
                className="px-2 py-0.5 rounded-md bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 text-[11px] flex items-center gap-1 cursor-pointer transition-colors"
              >
                <BookOpen className="w-3 h-3" />
                <span>{lang === 'el' ? '📑 Σύνοψη & SOS Θέματα' : '📑 Summary & SOS'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Input box form with hacker terminal theme */}
        <form
          onSubmit={handleSubmit}
          className={`relative flex flex-col rounded-xl border ${currentTheme.classes.borderPrimary} ${currentTheme.classes.bgInput} shadow-md shadow-black/40 focus-within:border-amber-400 focus-within:ring-2 focus-within:ring-amber-500/20 transition-all`}
        >
          <div className="flex items-center justify-between px-3 pt-2 text-[11px] text-slate-400 select-none">
            <span className={`hidden font-bold sm:inline ${currentTheme.classes.textAccent}`}>nickbee@academic:~$</span>
            {editText !== undefined && editText !== null && <button type="button" onClick={onCancelEdit} className="text-[10px] text-rose-300 hover:text-white cursor-pointer">Cancel edit</button>}
          </div>

          <textarea
            rows={2}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={isGenerating || !isOnline}
            placeholder={
              !isOnline
                ? lang === 'el'
                  ? '⚠️ Δεν υπάρχει σύνδεση στο Internet...'
                  : '⚠️ No Internet connection...'
                : lang === 'el'
                ? isCompactViewport
                  ? 'Γράψε την ερώτησή σου...'
                  : 'Πληκτρολογήστε ερώτηση, ζητήστε Quiz ή ανεβάστε φωτογραφίες ύλης...'
                : isCompactViewport
                ? 'Write your question...'
                : 'Ask questions, request quizzes, or upload syllabus photos...'
            }
            className="w-full resize-none px-3 py-2 text-base sm:py-1.5 sm:text-sm bg-transparent text-slate-100 placeholder-slate-500 focus:outline-none disabled:opacity-50 font-mono leading-relaxed"
          />

          {/* Bottom Toolbar inside input container */}
          <div className="flex items-center justify-between gap-1.5 p-2 pt-1 text-xs border-t border-white/10 sm:flex-wrap sm:gap-2 sm:p-2.5 sm:pt-1">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto sm:flex-wrap sm:gap-1.5">
              {/* Hidden file input */}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,audio/*,video/*,application/pdf,text/*"
                onChange={handleFileSelect}
                className="hidden"
              />
              <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" onChange={handleFileSelect} className="hidden" aria-label={lang === 'el' ? 'Λήψη φωτογραφίας' : 'Capture photo'} />

              {/* Upload photos/syllabus button */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={`shrink-0 rounded-lg p-2 ${currentTheme.classes.textMuted} transition-colors hover:text-white cursor-pointer sm:p-1.5`}
                title="Ανέβασμα πολλαπλών φωτογραφιών ύλης, διαφανειών ή αρχείων"
              >
                <Paperclip className="w-3.5 h-3.5" />
                <span className="hidden sm:inline text-[11px] font-bold font-mono">upload</span>
              </button>
              <button type="button" onClick={() => cameraInputRef.current?.click()} className="shrink-0 rounded-lg p-2 text-slate-300 transition-colors hover:text-amber-200 sm:p-1.5" title={lang === 'el' ? 'Λήψη φωτογραφίας με την κάμερα' : 'Capture a photo with the camera'} aria-label={lang === 'el' ? 'Κάμερα' : 'Camera'}>
                <Camera className="h-3.5 w-3.5" />
              </button>
              <button type="button" onClick={toggleVoiceInput} disabled={isGenerating || !isOnline} aria-pressed={isListening} className={`shrink-0 rounded-lg p-2 transition-colors sm:p-1.5 ${isListening ? 'bg-rose-500/20 text-rose-300' : 'text-slate-300 hover:text-amber-200'}`} title={isListening ? (lang === 'el' ? 'Διακοπή φωνητικής εισαγωγής' : 'Stop voice input') : (lang === 'el' ? 'Φωνητική εισαγωγή' : 'Voice input')} aria-label={lang === 'el' ? 'Φωνητική εισαγωγή' : 'Voice input'}>
                <Mic className="h-3.5 w-3.5" />
                <span className="sr-only">{isListening ? (lang === 'el' ? 'Ακούω' : 'Listening') : ''}</span>
              </button>

              {/* University Hub button */}
              {onOpenUniversityHub && (
                <button
                  type="button"
                  onClick={onOpenUniversityHub}
                  className={`shrink-0 rounded-lg border border-amber-500/30 bg-amber-500/15 p-2 text-amber-300 transition-colors hover:bg-amber-500/25 cursor-pointer sm:flex sm:items-center sm:gap-1 sm:p-1.5 sm:text-[11px] sm:font-bold sm:font-mono`}
                  title="Πανεπιστημιακό Κέντρο: Μαζική Ύλη & Γεννήτρια Quiz"
                >
                  <GraduationCap className="w-3.5 h-3.5 text-amber-400" />
                  <span className="hidden sm:inline">{lang === 'el' ? 'Ύλη & Quiz' : 'Syllabus & Quiz'}</span>
                </button>
              )}

              {/* Optional external-search hint for Google Search grounding */}
              <button
                type="button"
                onClick={() => setUseSearchGrounding(!useSearchGrounding)}
                className={`shrink-0 rounded-lg p-2 transition-colors cursor-pointer sm:flex sm:items-center sm:gap-1 sm:p-1.5 sm:text-[11px] sm:font-mono ${
                  useSearchGrounding
                    ? `${currentTheme.classes.badgeBg} ${currentTheme.classes.badgeText} border ${currentTheme.classes.borderPrimary} font-bold`
                    : 'text-slate-500 hover:text-slate-200'
                }`}
                title="Σήμανση ότι απαιτείται εξωτερική αναζήτηση"
              >
                <Globe className="w-3.5 h-3.5" />
                <span className="hidden md:inline">External Search</span>
              </button>

            </div>

            <div className="ml-1 flex shrink-0 items-center gap-1.5 sm:ml-auto sm:gap-2">
              <div className="hidden items-center gap-1 rounded-lg border border-white/10 bg-black/30 p-1 sm:flex" aria-label="Chat zoom">
                <button type="button" onClick={() => onChatScaleChange(Math.max(0.8, Number((chatScale - 0.1).toFixed(2))))} className="rounded px-2 py-1 text-[11px] font-bold text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer" aria-label="Decrease chat zoom">A-</button>
                <span className="min-w-8 text-center text-[10px] text-amber-300">{Math.round(chatScale * 100)}%</span>
                <button type="button" onClick={() => onChatScaleChange(Math.min(1.3, Number((chatScale + 0.1).toFixed(2))))} className="rounded px-2 py-1 text-[11px] font-bold text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer" aria-label="Increase chat zoom">A+</button>
              </div>
              {/* Auto Encrypt & Save Button */}
              <button
                type="button"
                onClick={onSaveAndEncrypt}
                className={`rounded-lg border p-2 text-slate-200 transition-all hover:border-amber-400 hover:text-white cursor-pointer sm:flex sm:items-center sm:gap-1.5 sm:px-2.5 sm:py-1.5 sm:text-xs sm:font-mono sm:font-bold ${currentTheme.classes.borderMuted}`}
                title="Save user questions to an encrypted session (.enc)"
              >
                <Lock className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">save</span>
              </button>

              {/* Submit button */}
              <button
                type="submit"
                disabled={(!inputText.trim() && attachments.length === 0) || isGenerating || !isOnline}
                className={`p-2 rounded-lg ${currentTheme.classes.btnPrimary} ${currentTheme.classes.btnPrimaryHover} disabled:opacity-40 font-bold shadow-md shadow-amber-500/20 transition-all flex items-center justify-center cursor-pointer`}
                title={editText !== undefined && editText !== null ? 'Save & Submit' : 'Send message'}
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </div>
        </form>

        {/* Footnote */}
        <div className="hidden items-center justify-between px-1 text-[10px] text-slate-500 font-mono sm:flex">
          <span>🎓 University Academic AI &bull; Fernet AES-128</span>
          <span className="hidden sm:inline">⚡ Multi-Photo Syllabus Ready</span>
        </div>
      </div>
    </div>
  );
};
