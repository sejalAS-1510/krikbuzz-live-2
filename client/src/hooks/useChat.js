import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchChatMessages, sendChatMessage } from '../services/api.js';
import { getUserInitials } from '../utils/validation.js';

export const MAX_CHAT_LENGTH = 300;
export const MAX_CLIENT_CHAT_MESSAGES = 100;

const formatMessageTime = (isoString) => {
  const date = isoString ? new Date(isoString) : new Date();
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(
    2,
    '0'
  )}`;
};

const normalizeChatMessage = (raw) => {
  if (!raw || !raw.id) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Fan';
  const createdAt = raw.createdAt || new Date().toISOString();
  const createdAtMs = new Date(createdAt).getTime();

  return {
    id: String(raw.id),
    userId: raw.userId ? String(raw.userId) : '',
    username: name,
    initials: getUserInitials(name),
    text: typeof raw.text === 'string' ? raw.text : '',
    createdAt,
    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0,
    timestamp: formatMessageTime(createdAt),
  };
};

const mergeMessages = (existing, incomingList) => {
  const byId = new Map();
  for (const msg of existing) {
    if (msg?.id) byId.set(msg.id, msg);
  }
  for (const raw of incomingList) {
    const normalized = normalizeChatMessage(raw);
    if (normalized) {
      byId.set(normalized.id, normalized);
    }
  }

  const sorted = [...byId.values()].sort((a, b) => {
    if (a.createdAtMs !== b.createdAtMs) {
      return a.createdAtMs - b.createdAtMs;
    }
    return a.id.localeCompare(b.id);
  });

  return sorted.length > MAX_CLIENT_CHAT_MESSAGES
    ? sorted.slice(sorted.length - MAX_CLIENT_CHAT_MESSAGES)
    : sorted;
};

/**
 * Manages live persistent fan chat for a match:
 * - Loads latest 50 chronological messages on mount
 * - Merges live WebSocket `chat_message` events with ID deduplication
 * - Refreshes once on WebSocket reconnect to recover missed messages
 * - Enforces draft preservation, 422 moderation feedback, 429 Retry-After
 *   countdown, 503 unavailable handling, and double-submit protection
 */
export const useChat = ({
  matchId = 'demo',
  token = null,
  lastChatMessage = null,
  connectionStatus = null,
  enabled = true,
}) => {
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(enabled);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState(0);
  const [lastOwnMessageId, setLastOwnMessageId] = useState(null);

  const hasLoadedRef = useRef(false);
  const sendingRef = useRef(false);
  const requestGenRef = useRef(0);
  const abortRef = useRef(null);
  const prevConnectionRef = useRef(connectionStatus);
  const retryTimerRef = useRef(null);

  const loadHistory = useCallback(async () => {
    if (!enabled || !matchId) {
      return;
    }

    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const gen = requestGenRef.current + 1;
    requestGenRef.current = gen;

    if (!hasLoadedRef.current) {
      setLoading(true);
    }
    setLoadError('');

    try {
      const data = await fetchChatMessages(matchId, { signal: controller.signal });
      if (gen !== requestGenRef.current) {
        return;
      }
      const list = Array.isArray(data?.messages) ? data.messages : [];
      hasLoadedRef.current = true;
      setMessages((prev) => mergeMessages(prev, list));
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError' || gen !== requestGenRef.current) {
        return;
      }
      setLoadError(err?.message || 'Unable to load fan chat right now.');
    } finally {
      if (gen === requestGenRef.current) {
        setLoading(false);
      }
    }
  }, [enabled, matchId]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      setLoadError('');
      return undefined;
    }

    hasLoadedRef.current = false;
    setMessages([]);
    void loadHistory();

    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [enabled, loadHistory]);

  // Merge incoming live chat_message WebSocket events (deduplicated by message ID)
  useEffect(() => {
    if (!enabled || !lastChatMessage || !lastChatMessage.id) {
      return;
    }
    if (lastChatMessage.matchId && lastChatMessage.matchId !== matchId) {
      return;
    }
    setMessages((prev) => mergeMessages(prev, [lastChatMessage]));
    setLoadError('');
  }, [enabled, lastChatMessage, matchId]);

  // Refresh history once when WebSocket recovers from offline/reconnecting
  useEffect(() => {
    const prev = prevConnectionRef.current;
    prevConnectionRef.current = connectionStatus;
    if (
      enabled &&
      connectionStatus === 'live' &&
      (prev === 'offline' || prev === 'reconnecting')
    ) {
      void loadHistory();
    }
  }, [enabled, connectionStatus, loadHistory]);

  // Live 1-second countdown for HTTP 429 Retry-After window
  useEffect(() => {
    if (retryTimerRef.current !== null) {
      window.clearInterval(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    if (retryAfterSeconds <= 0) {
      return undefined;
    }

    retryTimerRef.current = window.setInterval(() => {
      setRetryAfterSeconds((current) => {
        if (current <= 1) {
          if (retryTimerRef.current !== null) {
            window.clearInterval(retryTimerRef.current);
            retryTimerRef.current = null;
          }
          setSendError((prev) => (prev?.kind === 'rate_limit' ? null : prev));
          return 0;
        }
        return current - 1;
      });
    }, 1000);

    return () => {
      if (retryTimerRef.current !== null) {
        window.clearInterval(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [retryAfterSeconds > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clear auth-bound transient error state on logout
  useEffect(() => {
    if (!token) {
      setSendError(null);
      setSending(false);
      sendingRef.current = false;
    }
  }, [token]);

  const clearSendError = useCallback(() => {
    setSendError((prev) => (prev?.kind === 'rate_limit' ? prev : null));
  }, []);

  const sendMessage = useCallback(
    async (rawText) => {
      if (!enabled || !token || sendingRef.current || retryAfterSeconds > 0) {
        return { ok: false };
      }

      const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
      if (!trimmed) {
        setSendError({ kind: 'validation', message: 'Please enter a message.' });
        return { ok: false, kind: 'validation' };
      }
      if (trimmed.length > MAX_CHAT_LENGTH) {
        setSendError({
          kind: 'validation',
          message: `Messages must be ${MAX_CHAT_LENGTH} characters or fewer.`,
        });
        return { ok: false, kind: 'validation' };
      }

      sendingRef.current = true;
      setSending(true);
      setSendError(null);

      try {
        const data = await sendChatMessage(matchId, trimmed, token);
        if (data?.message) {
          setMessages((prev) => mergeMessages(prev, [data.message]));
          setLastOwnMessageId(String(data.message.id));
        }
        setDraft('');
        setLoadError('');
        return { ok: true, message: data?.message || null };
      } catch (err) {
        const status = err?.status ?? 0;

        if (status === 422) {
          setSendError({
            kind: 'moderation',
            message:
              err.message ||
              'Message blocked by moderation guidelines. Please keep chat respectful.',
          });
          return { ok: false, kind: 'moderation' };
        }

        if (status === 429) {
          const seconds =
            Number.isInteger(err?.retryAfterSeconds) && err.retryAfterSeconds > 0
              ? err.retryAfterSeconds
              : 10;
          setRetryAfterSeconds(seconds);
          setSendError({
            kind: 'rate_limit',
            message: 'You are sending messages too quickly.',
          });
          return { ok: false, kind: 'rate_limit' };
        }

        if (status === 503) {
          setSendError({
            kind: 'unavailable',
            message: 'Chat moderation is temporarily unavailable. Please try again.',
          });
          return { ok: false, kind: 'unavailable' };
        }

        if (status === 401) {
          setSendError({
            kind: 'auth',
            message: 'Your session expired. Please log in again to send messages.',
          });
          return { ok: false, kind: 'auth' };
        }

        setSendError({
          kind: 'error',
          message: err?.message || 'Unable to send your message. Please try again.',
        });
        return { ok: false, kind: 'error' };
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [enabled, matchId, retryAfterSeconds, token]
  );

  return {
    messages,
    loading,
    loadError,
    draft,
    setDraft,
    sending,
    sendError,
    retryAfterSeconds,
    lastOwnMessageId,
    sendMessage,
    clearSendError,
    refresh: loadHistory,
  };
};
