import React, { useEffect, useRef, useState } from 'react';
import { Send, X, Trash2 } from 'lucide-react';

interface BuddyMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  meta?: string;
}

interface BuddyChatProps {
  lang: 'el' | 'en';
}

const STORAGE_KEY = 'nickbee-buddy-messages';
const GREETING: BuddyMessage = {
  id: 'buddy-hello',
  role: 'model',
  text: 'Γεια σου! Είμαι το Μελισσάκι 🐝 Ρώτα με ό,τι θέλεις, απλά και γρήγορα.',
};

function loadMessages(): BuddyMessage[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as BuddyMessage[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        const clean = parsed
          .filter((item) => item && (item.role === 'user' || item.role === 'model') && typeof item.text === 'string')
          .map((item) => ({ id: String(item.id || Math.random()), role: item.role, text: item.text, ...(item.meta ? { meta: String(item.meta) } : {}) }));
        if (clean.length > 0) return clean.slice(-40);
      }
    }
  } catch {
    // Start fresh.
  }
  return [GREETING];
}

/**
 * Small floating chat that talks only to local Ollama.
 * It has no study modes, no attachments and no connection to the main chat history.
 */
export const BuddyChat: React.FC<BuddyChatProps> = ({ lang }) => {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<BuddyMessage[]>(loadMessages);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-40)));
    } catch {
      // Ignore storage quota errors.
    }
  }, [messages]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, busy, open]);

  const send = async () => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    const userMessage: BuddyMessage = { id: Math.random().toString(), role: 'user', text: trimmed };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setText('');
    setBusy(true);
    try {
      const res = await fetch('/api/chat/buddy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: nextMessages
            .filter((message) => message.id !== GREETING.id)
            .slice(-12)
            .map((message) => ({ role: message.role, text: message.text })),
        }),
      });
      const data = await res.json() as { text?: string; error?: string; provider?: string; durationMs?: number };
      if (!res.ok) throw new Error(data.error || 'Το Μελισσάκι δεν απάντησε.');
      const seconds = typeof data.durationMs === 'number' ? `${Math.max(0.1, Math.round(data.durationMs / 100) / 10)}s` : '';
      setMessages((prev) => [
        ...prev,
        {
          id: Math.random().toString(),
          role: 'model',
          text: data.text || '…',
          meta: [data.provider || 'Ollama (τοπικά)', seconds].filter(Boolean).join(' • '),
        },
      ]);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        {
          id: Math.random().toString(),
          role: 'model',
          text: `⚠️ ${error instanceof Error ? error.message : 'Σφάλμα σύνδεσης.'}`,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const clear = () => setMessages([GREETING]);

  return (
    <>
      {open && (
        <div
          className="fixed bottom-20 right-4 z-40 flex h-[25rem] w-[21rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-amber-400/50 bg-slate-950/95 font-mono text-slate-100 shadow-2xl shadow-black/60 backdrop-blur-md"
          role="dialog"
          aria-label={lang === 'el' ? 'Μελισσάκι' : 'Little Bee'}
        >
          <div className="flex items-center justify-between gap-2 border-b border-amber-400/25 bg-gradient-to-r from-amber-500/20 to-transparent px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-amber-400/20 text-base">🐝</span>
              <div>
                <div className="text-xs font-black text-amber-200">{lang === 'el' ? 'Μελισσάκι' : 'Little Bee'}</div>
                <div className="text-[10px] text-slate-400">{lang === 'el' ? 'τοπικό chat · απλές ερωτήσεις' : 'local chat · simple questions'}</div>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={clear}
                className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-amber-200"
                title={lang === 'el' ? 'Καθαρισμός' : 'Clear'}
                aria-label={lang === 'el' ? 'Καθαρισμός' : 'Clear'}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-rose-300"
                title={lang === 'el' ? 'Κλείσιμο' : 'Close'}
                aria-label={lang === 'el' ? 'Κλείσιμο' : 'Close'}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div ref={listRef} className="flex-1 space-y-2 overflow-y-auto px-3 py-3 text-xs leading-relaxed">
            {messages.map((message) => (
              <div key={message.id} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] whitespace-pre-wrap break-words rounded-xl border px-2.5 py-1.5 ${
                    message.role === 'user'
                      ? 'rounded-tr-xs border-amber-400/40 bg-amber-500/15 text-amber-100'
                      : 'rounded-tl-xs border-white/10 bg-slate-900/80 text-slate-200'
                  }`}
                >
                  {message.text}
                  {message.meta && <div className="mt-1 text-[9px] text-emerald-400/70">{message.meta}</div>}
                </div>
              </div>
            ))}
            {busy && (
              <div className="flex justify-start">
                <div className="rounded-xl border border-white/10 bg-slate-900/80 px-2.5 py-1.5 text-slate-400">🐝 σκέφτομαι…</div>
              </div>
            )}
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
            className="flex items-center gap-1.5 border-t border-white/10 p-2"
          >
            <input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={lang === 'el' ? 'Ρώτα κάτι απλό…' : 'Ask something simple…'}
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-white outline-none placeholder:text-slate-500 focus:border-amber-400/60"
              maxLength={2000}
            />
            <button
              type="submit"
              disabled={busy || !text.trim()}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-amber-400 to-yellow-500 text-slate-950 transition hover:from-amber-300 hover:to-yellow-400 disabled:opacity-40"
              title={lang === 'el' ? 'Αποστολή' : 'Send'}
              aria-label={lang === 'el' ? 'Αποστολή' : 'Send'}
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="fixed bottom-4 right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full border-2 border-amber-200/70 bg-gradient-to-br from-amber-400 to-yellow-500 text-xl shadow-lg shadow-amber-500/30 transition hover:scale-105"
        title={lang === 'el' ? 'Μελισσάκι · γρήγορο τοπικό chat' : 'Little Bee · quick local chat'}
        aria-label={lang === 'el' ? 'Άνοιγμα Μελισσάκι' : 'Open Little Bee'}
      >
        🐝
      </button>
    </>
  );
};
