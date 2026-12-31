/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { Header } from './components/Header';
import { ChatArea } from './components/ChatArea';
import { InputBar } from './components/InputBar';
import { ThemeModal } from './components/ThemeModal';
import { UniversityHubModal } from './components/UniversityHubModal';
import { VaultModal } from './components/VaultModal';
import { BuddyChat } from './components/BuddyChat';
import nickbeeLogo from './assets/images/nickbee_logo_1787475390904.jpg';
import {
  ChatMessage,
  MultimodalAttachment,
  SystemStatus,
  ThemeSettings,
  AppTheme,
  StudyMode,
} from './types';
import { APP_THEMES, DEFAULT_THEME_SETTINGS, normalizeModelId } from './lib/themes';
import { AlertCircle, Check, Laptop, Smartphone, Trash2 } from 'lucide-react';
import { recordResponseTime } from './utils/responseTimeEstimator';

interface ConversationTab {
  id: string;
  title: string;
  messages: ChatMessage[];
  apiKeyId: string | null;
  modelId: string;
  studyMode: StudyMode;
  requestStartedAt: number | null;
}

interface ChatResponse {
  text?: string;
  groundingSources?: ChatMessage['groundingSources'];
  modelUsed?: string;
  provider?: string;
  taskType?: string;
  apiKeyFingerprint?: string;
  durationMs?: number;
}

const INTERACTIVE_WHITEBOARD_INSTRUCTION = `
Φτιάξε 4–6 βήματα διάλεξης και επέστρεψε ΜΟΝΟ ένα έγκυρο JSON αντικείμενο (χωρίς markdown fences ή άλλο κείμενο):
{"title":"Τίτλος","steps":[{"label":"Κεντρική Ιδέα","board":"...","note":"...","highlights":[{"text":"...","color":"amber"}],"visual":{"type":"none"},"checkQuestion":{"question":"...","options":["...","..."],"correctIndex":0,"explanation":"...","retryExplanation":"...","retryQuestion":{"question":"...","options":["...","..."],"correctIndex":0,"explanation":"..."}}}]}
- Σειρά: 1. Κεντρική Ιδέα, 2. Δομή / Τύπος (με visual), 3-4. Βήμα-Βήμα / Αντίδραση, 5. Παράδειγμα / Σύνοψη.
- board: σύντομες σημειώσεις/τύποι με LaTeX σε $...$ (π.χ. $\\frac{1}{2}$, $\\sqrt{x}$, $x^{2}$, $H_{2}O$), χωρίς κάθετο / για διαίρεση.
- visual.type: none | molecule (atoms με id, element, x, y & bonds με from, to, order 1|2|3) | reaction (reactants, products, condition, note) | triangle | bars | diagram. Κάθε βήμα έχει visual, τουλάχιστον ένα βήμα με σχέδιο.
- Όταν ζητείται άσκηση: άσκηση τύπου Τράπεζας Θεμάτων Πανελλαδικών με 3-4 υποερωτήματα (α), (β), (γ), (δ) και ένα βήμα λύσης για κάθε υποερώτημα.
- Βάλε 1-2 σύντομα checkQuestion (με retryQuestion/retryExplanation αν ο μαθητής κάνει λάθος).
- Μην επινοείς δεδομένα. Χρησιμοποίησε απλή ελληνική εξήγηση.`;

async function requestChat(payload: Record<string, unknown>): Promise<ChatResponse> {
  const createResponse = await fetch('/api/chat/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const created = await createResponse.json() as { jobId?: string; error?: string };
  if (!createResponse.ok || !created.jobId) {
    throw new Error(created.error || 'Chat request failed');
  }

  const pollingStartedAt = Date.now();
  while (true) {
    await new Promise((resolve) => window.setTimeout(resolve, 1500));
    if (Date.now() - pollingStartedAt > 200_000) {
      throw new Error('Η AI ανάλυση έληξε χωρίς απόκριση. Δοκίμασε ξανά ή επίλεξε άλλο μοντέλο.');
    }
    const response = await fetch(`/api/chat/jobs/${encodeURIComponent(created.jobId)}`);
    const job = await response.json() as {
      status?: 'pending' | 'completed' | 'failed';
      result?: ChatResponse;
      error?: string;
      durationMs?: number;
    };
    if (!response.ok) throw new Error(job.error || 'Δεν ήταν δυνατή η ανάκτηση της προόδου της ανάλυσης.');
    if (job.status === 'completed' && job.result) return { ...job.result, durationMs: job.durationMs };
    if (job.status === 'failed') throw new Error(job.error || 'Chat request failed');
  }
}

export default function App() {
  const defaultModelId = normalizeModelId(localStorage.getItem('nickbee_model'));
  const defaultStudyMode: StudyMode = (() => {
    const saved = localStorage.getItem('nickbee-study-mode');
    if (saved === 'exercise') return 'math_physics';
    if (saved === 'coding') return 'code';
    return ['general', 'math_physics', 'whiteboard', 'vision', 'quiz', 'code'].includes(saved || '')
      ? saved as StudyMode
      : 'general';
  })();
  const [layoutMode, setLayoutMode] = useState<'mobile' | 'desktop'>(() => {
    const saved = sessionStorage.getItem('nickbee-layout-mode');
    return saved === 'mobile' ? 'mobile' : 'desktop';
  });
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [conversationTabs, setConversationTabs] = useState<ConversationTab[]>(() => {
    try {
      const saved = localStorage.getItem('nickbee-conversation-tabs');
      if (saved) {
        const parsed = JSON.parse(saved) as ConversationTab[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((tab) => ({
            ...tab,
            modelId: normalizeModelId(tab.modelId),
            studyMode: ['general', 'math_physics', 'whiteboard', 'vision', 'quiz', 'code'].includes(tab.studyMode)
              ? tab.studyMode
              : defaultStudyMode,
            requestStartedAt: null,
            messages: (tab.messages || []).map((message) => ({
              ...message,
              ...(message.attachment
                ? {
                    attachment: {
                      name: message.attachment.name,
                      mimeType: message.attachment.mimeType,
                      sizeBytes: message.attachment.sizeBytes,
                      dataBase64: '',
                    },
                  }
                : {}),
              ...(message.attachments
                ? {
                    attachments: message.attachments.map((attachment) => ({
                      name: attachment.name,
                      mimeType: attachment.mimeType,
                      sizeBytes: attachment.sizeBytes,
                      dataBase64: '',
                    })),
                  }
                : {}),
            })),
          }));
        }
      }
    } catch {
      // Fall back to a fresh conversation.
    }
    return [{ id: 'chat-1', title: 'Νέα συνομιλία', messages: [], apiKeyId: null, modelId: defaultModelId, studyMode: defaultStudyMode, requestStartedAt: null }];
  });
  const [activeTabId, setActiveTabId] = useState(() => {
    const saved = localStorage.getItem('nickbee-active-tab');
    return saved || 'chat-1';
  });
  const [editText, setEditText] = useState<string | null>(null);
  const [editMessageId, setEditMessageId] = useState<string | null>(null);
  const [chatScale, setChatScale] = useState(() => {
    const stored = Number(localStorage.getItem('nickbee-chat-scale'));
    return Number.isFinite(stored) && stored >= 0.8 && stored <= 1.3 ? stored : 1;
  });
  const [generatingTabs, setGeneratingTabs] = useState<Set<string>>(new Set());
  const [clock, setClock] = useState(() => Date.now());
  const [activeView, setActiveView] = useState<'studio'>('studio');
  const [useSearchGrounding, setUseSearchGrounding] = useState(false);
  const [lang, setLang] = useState<'el' | 'en'>('el');
  const [interactiveBoardEnabled, setInteractiveBoardEnabled] = useState(() => localStorage.getItem('nickbee-interactive-board') === 'true');
  const [studyMode, setStudyMode] = useState<StudyMode>(defaultStudyMode);

  // Selected AI model
  const [selectedModel, setSelectedModel] = useState<string>(defaultModelId);

  // Themes and visual settings
  const [themeSettings, setThemeSettings] = useState<ThemeSettings>(() => {
    try {
      const saved = localStorage.getItem('nickbee_theme_settings');
      return saved ? { ...DEFAULT_THEME_SETTINGS, ...JSON.parse(saved) } : DEFAULT_THEME_SETTINGS;
    } catch {
      return DEFAULT_THEME_SETTINGS;
    }
  });

  // Modals
  const [themeModalOpen, setThemeModalOpen] = useState(false);
  const [universityHubOpen, setUniversityHubOpen] = useState(false);
  const [vaultModalOpen, setVaultModalOpen] = useState(false);
  const [chemistryWorkspaceOpen, setChemistryWorkspaceOpen] = useState(false);
  const [chemistryWorkspaceRequest, setChemistryWorkspaceRequest] = useState(0);
  const [notification, setNotification] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  // Derive active theme object
  const currentTheme: AppTheme =
    APP_THEMES.find((t) => t.id === themeSettings.themeId) || APP_THEMES[0];
  const activeTab = conversationTabs.find((tab) => tab.id === activeTabId) || conversationTabs[0];
  const messages = activeTab.messages;
  const activeApiKeyId = activeTab.apiKeyId;
  const isMobileLayout = layoutMode === 'mobile';

  useEffect(() => {
    try {
      const persistedTabs = conversationTabs.map((tab) => ({
        ...tab,
        requestStartedAt: null,
        messages: tab.messages.map((message) => ({
          ...message,
          ...(message.attachment
            ? {
                attachment: {
                  name: message.attachment.name,
                  mimeType: message.attachment.mimeType,
                  sizeBytes: message.attachment.sizeBytes,
                },
              }
            : {}),
          ...(message.attachments
            ? {
                attachments: message.attachments.map((attachment) => ({
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  sizeBytes: attachment.sizeBytes,
                })),
              }
            : {}),
        })),
      }));
      localStorage.setItem('nickbee-conversation-tabs', JSON.stringify(persistedTabs));
    } catch {
      localStorage.removeItem('nickbee-conversation-tabs');
    }
  }, [conversationTabs]);

  useEffect(() => {
    const validActiveId = conversationTabs.some((tab) => tab.id === activeTabId)
      ? activeTabId
      : conversationTabs[0].id;
    if (validActiveId !== activeTabId) setActiveTabId(validActiveId);
    localStorage.setItem('nickbee-active-tab', validActiveId);
  }, [activeTabId, conversationTabs]);

  useEffect(() => {
    setSelectedModel(activeTab.modelId);
    setStudyMode(activeTab.studyMode);
  }, [activeTab.id, activeTab.modelId, activeTab.studyMode]);

  const selectLayoutMode = (mode: 'mobile' | 'desktop') => {
    sessionStorage.setItem('nickbee-layout-mode', mode);
    setLayoutMode(mode);
  };

  const updateConversationTab = (tabId: string, update: (tab: ConversationTab) => ConversationTab) => {
    setConversationTabs((tabs) => tabs.map((tab) => tab.id === tabId ? update(tab) : tab));
  };

  const createConversationTab = () => {
    const id = `chat-${Date.now()}`;
    setConversationTabs((tabs) => [...tabs, {
      id,
      title: 'Νέα συνομιλία',
      messages: [],
      apiKeyId: tabs.find((tab) => tab.id === activeTabId)?.apiKeyId ?? null,
      modelId: selectedModel,
      studyMode,
      requestStartedAt: null,
    }]);
    setActiveTabId(id);
  };

  const closeConversationTab = (id: string) => {
    if (conversationTabs.length === 1) return;
    const remaining = conversationTabs.filter((tab) => tab.id !== id);
    setConversationTabs(remaining);
    if (id === activeTabId) setActiveTabId(remaining[0].id);
  };

  const handleUpdateThemeSettings = (newSettings: Partial<ThemeSettings>) => {
    setThemeSettings((prev) => {
      const updated = { ...prev, ...newSettings };
      localStorage.setItem('nickbee_theme_settings', JSON.stringify(updated));
      return updated;
    });
  };

  const handleSelectModel = (modelId: string) => {
    setSelectedModel(modelId);
    localStorage.setItem('nickbee_model', modelId);
    updateConversationTab(activeTabId, (tab) => ({ ...tab, modelId }));
    showToast(
      lang === 'el' ? `Μοντέλο: ${modelId} ενεργοποιήθηκε` : `Model: ${modelId} activated`,
      'info'
    );
  };

  const fetchStatus = async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch('/api/status', {
        signal: controller.signal,
        headers: { 'Accept': 'application/json' },
      });
      clearTimeout(timeoutId);
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data === 'object') {
          setStatus(data);
          return;
        }
      }
    } catch {
      clearTimeout(timeoutId);
    }

    // Default optimistic state if server is momentarily unreachable
    setStatus((prev) =>
      prev || {
        online: true,
        appName: 'nickbee',
        keyFile: {
          path: 'secret.key',
          exists: true,
          valid: true,
          fingerprint: 'LIVE',
        },
        vault: {
          fileCount: 0,
          files: [],
        },
        model: selectedModel || 'auto',
      }
    );
  };

  useEffect(() => {
    fetchStatus();
    // Periodic status poll every 15s to keep connection badge accurate
    const timer = setInterval(fetchStatus, 15000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const showToast = (text: string, type: 'success' | 'info' | 'error' = 'success') => {
    setNotification({ type, text });
    setTimeout(() => setNotification(null), 4000);
  };

  const handleSendMessage = async (
    text: string,
    attachments?: MultimodalAttachment[] | MultimodalAttachment,
    mode: StudyMode = studyMode,
    displayTextOverride?: string
  ): Promise<string | undefined> => {
    const userMsgId = Math.random().toString();
    const requestTabId = activeTabId;
    if (generatingTabs.has(requestTabId)) return;
    const requestTab = conversationTabs.find((tab) => tab.id === requestTabId) || activeTab;
    const requestMessages = requestTab.messages;
    const requestApiKeyId = requestTab.apiKeyId;
    const requestModel = requestTab.modelId || selectedModel;
    const requestStudyMode = requestTab.studyMode || studyMode;
    const timestampStr = new Date().toLocaleTimeString();
    const internalPayload = text;
    const visibleText = displayTextOverride?.trim() || text;
    const useInteractiveBoard = mode === 'whiteboard' || (
      !displayTextOverride && (interactiveBoardEnabled || requestStudyMode === 'whiteboard')
    );
    const requestMode: StudyMode | 'interactive_board' = useInteractiveBoard
      ? 'interactive_board'
      : displayTextOverride ? 'general' : mode;

    // Normalize attachments to array
    const attachmentsArray: MultimodalAttachment[] = Array.isArray(attachments)
      ? attachments
      : attachments
      ? [attachments]
      : [];

    const primaryAttachment = attachmentsArray.length > 0 ? attachmentsArray[0] : undefined;

    const userMessage: ChatMessage = {
      id: userMsgId,
      role: 'user',
      text: visibleText,
      requestMode,
      requestModel,
      ...(displayTextOverride ? { internalPrompt: internalPayload } : {}),
      attachment: primaryAttachment,
      attachments: attachmentsArray.length > 0 ? attachmentsArray : undefined,
      timestamp: timestampStr,
    };

    const newHistory = [...requestMessages, userMessage];
    updateConversationTab(requestTabId, (tab) => ({ ...tab, messages: newHistory, title: tab.messages.length === 0 ? visibleText.slice(0, 28) || 'Νέα συνομιλία' : tab.title }));
    setGeneratingTabs((tabs) => new Set(tabs).add(requestTabId));
    const requestStartedAt = Date.now();
    updateConversationTab(requestTabId, (tab) => ({ ...tab, requestStartedAt }));

    try {
      // Format messages for server endpoint, ignoring error notices from history
      const payloadMessages = newHistory
        .filter((m) => !m.text.startsWith('⚠️ [Σφάλμα') && !m.text.startsWith('[Σφάλμα'))
        .map((m) => ({
          role: m.role,
          text: m.internalPrompt || m.text,
          attachment: m.attachment,
          attachments: m.attachments,
        }));

      const data = await requestChat({
        messages: payloadMessages,
        useSearchGrounding,
        model: requestModel,
        apiKeyId: requestApiKeyId,
        mode: useInteractiveBoard ? 'whiteboard' : (displayTextOverride ? 'general' : mode),
        ...(useInteractiveBoard ? { systemInstruction: INTERACTIVE_WHITEBOARD_INSTRUCTION } : {}),
      });

      const responseDurationMs = Date.now() - requestStartedAt;
      recordResponseTime(requestModel, requestMode, internalPayload, attachmentsArray.length, responseDurationMs);
      const aiMessage: ChatMessage = {
        id: Math.random().toString(),
        role: 'model',
        text: data.text || '',
        groundingSources: data.groundingSources,
        modelUsed: data.modelUsed,
        provider: data.provider,
        taskType: data.taskType,
        apiKeyFingerprint: data.apiKeyFingerprint,
        responseDurationMs,
        timestamp: new Date().toLocaleTimeString(),
      };

      updateConversationTab(requestTabId, (tab) => ({ ...tab, messages: [...tab.messages, aiMessage] }));
      await fetchStatus();
      return data.text;
    } catch (err: any) {
      const errMsg = err instanceof Error ? err.message : 'Error occurred';
      const errorResponse: ChatMessage = {
        id: Math.random().toString(),
        role: 'model',
        text: `⚠️ [Σφάλμα Ai]: ${errMsg}`,
        timestamp: new Date().toLocaleTimeString(),
      };
      updateConversationTab(requestTabId, (tab) => ({ ...tab, messages: [...tab.messages, errorResponse] }));
      showToast(errMsg, 'error');
      return `[Σφάλμα Ai]: ${errMsg}`;
    } finally {
      setGeneratingTabs((tabs) => {
        const next = new Set(tabs);
        next.delete(requestTabId);
        return next;
      });
      updateConversationTab(requestTabId, (tab) => ({ ...tab, requestStartedAt: null }));
    }
  };

  const handleEditSubmit = async (text: string, targetMessageId = editMessageId) => {
    if (!targetMessageId || !text.trim()) return;
    const requestTabId = activeTabId;
    const tab = conversationTabs.find((item) => item.id === requestTabId) || activeTab;
    const requestModel = tab.modelId || selectedModel;
    const requestStudyMode = tab.studyMode || studyMode;
    const messageIndex = tab.messages.findIndex((message) => message.id === targetMessageId && message.role === 'user');
    if (messageIndex < 0) return;
    const useInteractiveBoard = !tab.messages[messageIndex].internalPrompt && (
      interactiveBoardEnabled || studyMode === 'whiteboard'
    );
    const requestMode: StudyMode | 'interactive_board' = useInteractiveBoard ? 'interactive_board' : requestStudyMode;
    const updatedUser = { ...tab.messages[messageIndex], text: text.trim(), internalPrompt: undefined, requestMode, requestModel, timestamp: new Date().toLocaleTimeString() };
    const historyWithoutOldAnswer = tab.messages.slice(0, messageIndex).concat(updatedUser);
    updateConversationTab(requestTabId, (current) => ({ ...current, messages: historyWithoutOldAnswer }));
    setEditText(null);
    setEditMessageId(null);
    setGeneratingTabs((tabs) => new Set(tabs).add(requestTabId));
    const requestStartedAt = Date.now();
    updateConversationTab(requestTabId, (current) => ({ ...current, requestStartedAt }));
    try {
      const data = await requestChat({
        messages: historyWithoutOldAnswer.map(({ role, text: messageText, attachment, attachments, internalPrompt }) => ({ role, text: internalPrompt || messageText, attachment, attachments })),
        useSearchGrounding,
        model: requestModel,
        apiKeyId: tab.apiKeyId,
        mode: useInteractiveBoard ? 'whiteboard' : requestStudyMode,
        ...(useInteractiveBoard ? { systemInstruction: INTERACTIVE_WHITEBOARD_INSTRUCTION } : {}),
      });
      const responseDurationMs = Date.now() - requestStartedAt;
      recordResponseTime(selectedModel, requestMode, text, updatedUser.attachments?.length ?? 0, responseDurationMs);
      const replacement: ChatMessage = { id: Math.random().toString(), role: 'model', text: data.text || '', groundingSources: data.groundingSources, modelUsed: data.modelUsed, provider: data.provider, taskType: data.taskType, apiKeyFingerprint: data.apiKeyFingerprint, responseDurationMs, timestamp: new Date().toLocaleTimeString() };
      updateConversationTab(requestTabId, (current) => ({ ...current, messages: [...historyWithoutOldAnswer, replacement] }));
    } catch (error: any) {
      updateConversationTab(requestTabId, (current) => ({ ...current, messages: [...historyWithoutOldAnswer, { id: Math.random().toString(), role: 'model', text: `⚠️ [Σφάλμα] ${error.message || 'Edit regeneration failed'}`, timestamp: new Date().toLocaleTimeString() }] }));
    } finally {
      setGeneratingTabs((tabs) => { const next = new Set(tabs); next.delete(requestTabId); return next; });
      updateConversationTab(requestTabId, (current) => ({ ...current, requestStartedAt: null }));
    }
  };

  const selectApiForConversation = (tabId: string, apiKeyId: string) => {
    updateConversationTab(tabId, (tab) => ({ ...tab, apiKeyId }));
  };

  // Run an in-place whiteboard follow-up without leaving or replacing the current board.
  const handleBoardFollowup = async (prompt: string): Promise<string> => {
    const requestModel = activeTab.modelId || selectedModel;
    const data = await requestChat({
      messages: [{ role: 'user', text: prompt }],
      useSearchGrounding: false,
      model: requestModel,
      apiKeyId: activeTab.apiKeyId,
      mode: 'whiteboard',
      systemInstruction: INTERACTIVE_WHITEBOARD_INSTRUCTION,
    });
    return data.text || '';
  };

  const handleClearActiveTabHistory = () => {
    if (messages.length === 0) return;
    const confirmed = window.confirm(
      lang === 'el'
        ? `Να διαγραφεί το ιστορικό της καρτέλας «${activeTab.title}»;`
        : `Clear history for tab "${activeTab.title}"?`
    );
    if (!confirmed) return;
    updateConversationTab(activeTabId, (tab) => ({ ...tab, title: 'Νέα συνομιλία', messages: [], requestStartedAt: null }));
    showToast(lang === 'el' ? 'Η συνομιλία καθαρίστηκε.' : 'Conversation cleared.', 'info');
  };

  const handleClearAllLocalHistory = () => {
    const freshTab: ConversationTab = {
      id: `chat-${Date.now()}`,
      title: 'Νέα συνομιλία',
      messages: [],
      apiKeyId: null,
      modelId: selectedModel,
      studyMode,
      requestStartedAt: null,
    };
    setConversationTabs([freshTab]);
    setActiveTabId(freshTab.id);
    localStorage.removeItem('nickbee-conversation-tabs');
    localStorage.removeItem('nickbee-active-tab');
    showToast(lang === 'el' ? 'Όλες οι ενεργές συνομιλίες διαγράφηκαν.' : 'All active chats cleared.', 'success');
  };

  const handleLoadSessionToChat = (loadedMessages: Array<{ role?: string; text?: string; timestamp?: string }>, sessionTitle?: string) => {
    const normalizedMessages: ChatMessage[] = loadedMessages
      .filter((message) => message && typeof message.text === 'string' && message.text.trim())
      .map((message, index) => {
        const rawRole = (message.role || '').toLowerCase();
        const role: ChatMessage['role'] = rawRole === 'model' || rawRole === 'assistant' || rawRole === 'ai'
          ? 'model'
          : 'user';
        return {
          id: `vault-${Date.now()}-${index}`,
          role,
          text: message.text || '',
          timestamp: message.timestamp || new Date().toLocaleTimeString(),
        };
      });

    if (normalizedMessages.length === 0) return;

    const title = (sessionTitle || 'Συνομιλία Vault').slice(0, 40);
    if (activeTab.messages.length === 0) {
      updateConversationTab(activeTabId, (tab) => ({ ...tab, title, messages: normalizedMessages }));
    } else {
      const id = `chat-${Date.now()}`;
      setConversationTabs((tabs) => [...tabs, {
        id,
        title,
        messages: normalizedMessages,
        apiKeyId: activeTab.apiKeyId,
        modelId: selectedModel,
        studyMode,
        requestStartedAt: null,
      }]);
      setActiveTabId(id);
    }
    showToast(lang === 'el' ? `Φορτώθηκε: ${title}` : `Loaded: ${title}`, 'success');
  };

  const handleSaveAndEncrypt = async (): Promise<string | undefined> => {
    const userMessages = messages.filter((message) => message.role === 'user');
    if (userMessages.length === 0) {
      showToast(
        lang === 'el' ? 'Δεν υπάρχουν μηνύματα για κρυπτογράφηση.' : 'No messages to encrypt.',
        'info'
      );
      return 'Δεν υπήρχαν μηνύματα για αποθήκευση.';
    }

    try {
      const requestedFilename = window.prompt(
        lang === 'el' ? 'Όνομα συνομιλίας (χωρίς .enc):' : 'Conversation name (without .enc):',
        activeTab.title === 'Νέα συνομιλία' ? '' : activeTab.title
      );
      if (requestedFilename === null) return 'Η αποθήκευση ακυρώθηκε.';
      const historyLog = userMessages.map((message, index) => {
          const chemistryMatch = message.text.match(/αντιδρώντα\s+(.+?)\s+και έπειτα/i);
          const text = message.text.includes('[[NICKBEE_CHEMISTRY_REACTION_LAB]]')
            ? (chemistryMatch ? `Πρόβλεψη αντίδρασης: ${chemistryMatch[1]}` : 'Αίτημα προσομοίωσης χημικής αντίδρασης')
            : message.text.replace(/\[\[NICKBEE_CHEMISTRY_REACTION_LAB\]\]\s*/g, '').trim();
          return {
            role: `nickbee · Ερώτηση ${index + 1}`,
            text,
            attachment: message.attachment
              ? { name: message.attachment.name, mimeType: message.attachment.mimeType }
              : undefined,
            attachments: message.attachments?.map((attachment) => ({ name: attachment.name, mimeType: attachment.mimeType })),
            timestamp: message.timestamp,
          };
        });

      const res = await fetch('/api/sessions/save-encrypted', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ historyLog, customFilename: requestedFilename.trim() || undefined }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to encrypt session');
      }

      fetchStatus();
      showToast(
        lang === 'el'
          ? `🔒 Η συνομιλία αποθηκεύτηκε κρυπτογραφημένη ως: ${data.filename}`
          : `🔒 Session encrypted and saved as: ${data.filename}`,
        'success'
      );

      return `🔒 Η συνομιλία αποθηκεύτηκε κρυπτογραφημένη ως: ${data.filename}`;
    } catch (err: any) {
      showToast(err.message || 'Encryption failed', 'error');
      return `❌ Σφάλμα: ${err.message}`;
    }
  };

  if (!layoutMode) {
    return (
      <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-[#080b16] px-6 text-slate-100">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_25%,rgba(16,185,129,0.16),transparent_38%),radial-gradient(ellipse_at_15%_85%,rgba(59,130,246,0.12),transparent_35%)]" />
        <div className="relative flex w-full max-w-sm flex-col items-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-emerald-300/50 bg-slate-900 shadow-[0_0_45px_rgba(16,185,129,0.25)]">
            <img src={nickbeeLogo} alt="" className="h-full w-full object-cover" />
          </div>
          <h1 className="mb-10 text-3xl font-black tracking-tight text-white">
            <span className="text-emerald-300">nick</span>bee
            <span className="ml-2 text-sm font-medium tracking-[0.2em] text-slate-400"> AI</span>
          </h1>
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => selectLayoutMode('desktop')}
              aria-label="Laptop layout"
              className="group flex h-28 w-28 items-center justify-center rounded-3xl border border-white/10 bg-white/5 text-slate-300 shadow-xl backdrop-blur transition hover:-translate-y-1 hover:border-cyan-300/60 hover:bg-cyan-300/10 hover:text-cyan-200 hover:shadow-[0_12px_40px_rgba(34,211,238,0.16)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
            >
              <Laptop className="h-11 w-11 transition-transform group-hover:scale-110" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => selectLayoutMode('mobile')}
              aria-label="Mobile layout"
              className="group flex h-28 w-28 items-center justify-center rounded-3xl border border-white/10 bg-white/5 text-slate-300 shadow-xl backdrop-blur transition hover:-translate-y-1 hover:border-emerald-300/60 hover:bg-emerald-300/10 hover:text-emerald-200 hover:shadow-[0_12px_40px_rgba(16,185,129,0.16)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            >
              <Smartphone className="h-10 w-10 transition-transform group-hover:scale-110" strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <div
      className={`${isMobileLayout ? 'mx-auto h-auto min-h-dvh w-full max-w-140 overflow-visible' : 'h-dvh min-h-0 overflow-hidden max-lg:h-auto max-lg:min-h-dvh max-lg:overflow-visible'} flex flex-col ${currentTheme.classes.bgRoot} text-slate-100 font-mono antialiased selection:bg-amber-500/30 selection:text-amber-200`}
    >
      {/* Toast Notification */}
      {notification && (
        <div className="fixed top-4 right-4 z-50 animate-bounce">
          <div
            className={`px-4 py-2.5 rounded-xl shadow-lg border text-xs font-bold font-mono flex items-center gap-2 ${
              notification.type === 'success'
                ? `${currentTheme.classes.btnPrimary} shadow-amber-500/20`
                : notification.type === 'error'
                ? 'bg-rose-600 text-white border-rose-500 shadow-rose-600/20'
                : `${currentTheme.classes.bgPanel} ${currentTheme.classes.textAccent} ${currentTheme.classes.borderPrimary}`
            }`}
          >
            {notification.type === 'success' ? (
              <Check className="w-4 h-4 text-slate-950" />
            ) : notification.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-white" />
            ) : (
              <span>🐝</span>
            )}
            <span>{notification.text}</span>
          </div>
        </div>
      )}

      {/* Header with Traffic Lights, Official Logo, Theme Selector & Model Controls */}
      <Header
        status={status}
        activeView={activeView}
        setActiveView={setActiveView}
        onOpenThemeModal={() => setThemeModalOpen(true)}
        onOpenUniversityHub={() => setUniversityHubOpen(true)}
        onOpenVault={() => setVaultModalOpen(true)}
        layoutMode={layoutMode}
        onLayoutModeChange={selectLayoutMode}
        selectedModel={selectedModel}
        activeApiKeyId={activeApiKeyId}
        onSelectModel={handleSelectModel}
        currentTheme={currentTheme}
        lang={lang}
        setLang={setLang}
      />

      {/* Main Content Area */}
      <main className={`${isMobileLayout ? 'flex-none overflow-visible' : 'flex min-h-0 flex-1 flex-col overflow-hidden max-lg:flex-none max-lg:overflow-visible'} ${currentTheme.classes.bgRoot}`}>
        <div className={`${isMobileLayout ? 'mx-auto flex h-auto min-h-0 w-full flex-none flex-col overflow-visible' : 'mx-auto flex h-full min-h-0 w-full max-w-7xl flex-1 flex-col overflow-hidden max-lg:h-auto max-lg:flex-none max-lg:overflow-visible'}`}>
            <div className="flex items-center gap-1 border-b border-white/10 px-3 py-2 overflow-x-auto max-lg:sticky max-lg:top-0 max-lg:z-20 max-lg:bg-slate-950/95">
              {conversationTabs.map((tab) => (
                <div key={tab.id} className={`flex items-center gap-1 shrink-0 rounded-lg border px-2 py-1 text-xs ${tab.id === activeTabId ? 'border-amber-400 bg-amber-500/15 text-amber-200' : 'border-white/10 text-slate-400'}`}>
                  <button onClick={() => setActiveTabId(tab.id)} className="max-w-36 truncate">{tab.title}</button>
                  {tab.requestStartedAt && <span className="text-[10px] text-emerald-300 tabular-nums">AI {Math.floor((clock - tab.requestStartedAt) / 1000)}s</span>}
                  <select value={tab.apiKeyId || ''} onChange={(event) => selectApiForConversation(tab.id, event.target.value)} className="max-w-24 bg-transparent text-[10px] text-amber-300" title="API συνομιλίας">
                    <option value="">Auto</option>
                    {(status?.apiKeys || []).map((api) => <option key={api.fingerprint} value={api.fingerprint}>{api.label}</option>)}
                  </select>
                  <button onClick={() => closeConversationTab(tab.id)} className="text-slate-400 hover:text-rose-300" title="Κλείσιμο καρτέλας">×</button>
                </div>
              ))}
              <button onClick={createConversationTab} className="rounded-lg border border-amber-500/40 px-2 py-1 text-xs text-amber-300 hover:bg-amber-500/15" title="Νέα παράλληλη συνομιλία">+</button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearActiveTabHistory}
                  className="ml-auto flex shrink-0 items-center gap-1 rounded-lg border border-rose-500/30 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-950/40 cursor-pointer"
                  title={lang === 'el' ? 'Καθαρισμός ενεργής συνομιλίας' : 'Clear current conversation'}
                >
                  <Trash2 className="h-3 w-3" />
                  <span className="hidden sm:inline">{lang === 'el' ? 'Καθαρισμός' : 'Clear'}</span>
                </button>
              )}
            </div>
            {/* Chat message stream */}
            <ChatArea
              key={activeTabId}
              tabId={activeTabId}
              messages={messages}
              isGenerating={generatingTabs.has(activeTabId)}
              lang={lang}
              currentTheme={currentTheme}
              themeSettings={themeSettings}
              selectedModel={selectedModel}
              interactiveBoardEnabled={interactiveBoardEnabled}
              chatScale={chatScale}
              onEditMessage={(messageId, text) => { void handleEditSubmit(text, messageId); }}
              onOpenUniversityHub={() => setUniversityHubOpen(true)}
              chemistryWorkspaceOpen={chemistryWorkspaceOpen}
              onChemistryWorkspaceOpenChange={setChemistryWorkspaceOpen}
              chemistryWorkspaceRequest={chemistryWorkspaceRequest}
              layoutMode={layoutMode}
              onSendMessage={handleSendMessage}
              onBoardFollowup={handleBoardFollowup}
              studyMode={studyMode}
              onQuickCommand={(cmd) => {
                if (cmd === 'upload') {
                  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
                  input?.click();
                }
                if (cmd === 'exit') handleSaveAndEncrypt();
              }}
              inputBar={
                <InputBar
                  onSendMessage={handleSendMessage}
                  onSaveAndEncrypt={handleSaveAndEncrypt}
                  onOpenUniversityHub={() => setUniversityHubOpen(true)}
                  isGenerating={generatingTabs.has(activeTabId)}
                  isOnline={status?.online ?? true}
                  useSearchGrounding={useSearchGrounding}
                  setUseSearchGrounding={setUseSearchGrounding}
                  studyMode={studyMode}
                  interactiveBoardEnabled={interactiveBoardEnabled}
                  onInteractiveBoardChange={(enabled) => {
                    setInteractiveBoardEnabled(enabled);
                    localStorage.setItem('nickbee-interactive-board', String(enabled));
                  }}
                  onStudyModeChange={(mode) => {
                    setStudyMode(mode);
                    localStorage.setItem('nickbee-study-mode', mode);
                    updateConversationTab(activeTabId, (tab) => ({ ...tab, studyMode: mode }));
                  }}
                  lang={lang}
                  currentTheme={currentTheme}
                  chatScale={chatScale}
                  onChatScaleChange={(next) => {
                    setChatScale(next);
                    localStorage.setItem('nickbee-chat-scale', String(next));
                  }}
                  editText={editText}
                  onSubmitEdit={handleEditSubmit}
                  onCancelEdit={() => { setEditText(null); setEditMessageId(null); }}
                />
              }
            />
        </div>
      </main>

      {/* University Academic & Quiz Hub Modal */}
      <UniversityHubModal
        isOpen={universityHubOpen}
        onClose={() => setUniversityHubOpen(false)}
        onRunAction={(prompt, atts, displayText) => handleSendMessage(prompt, atts, undefined, displayText)}
        currentTheme={currentTheme}
        lang={lang}
        onOpenChemistry={() => { setChemistryWorkspaceOpen(true); setChemistryWorkspaceRequest((request) => request + 1); }}
      />


      {/* Vault, Encrypted History & API Keys Modal */}
      <VaultModal
        isOpen={vaultModalOpen}
        onClose={() => setVaultModalOpen(false)}
        onLoadSessionToChat={handleLoadSessionToChat}
        onClearLocalHistory={handleClearAllLocalHistory}
        onDataChanged={fetchStatus}
        lang={lang}
      />

      {/* Theme & Shades Customizer Modal */}
      <ThemeModal
        isOpen={themeModalOpen}
        onClose={() => setThemeModalOpen(false)}
        settings={themeSettings}
        onUpdateSettings={handleUpdateThemeSettings}
        lang={lang}
        currentTheme={currentTheme}
      />

      {/* Separate local chat buddy (Ollama only). It does not touch app tools or history. */}
      <BuddyChat lang={lang} />
    </div>
  );
}
