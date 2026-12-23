import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowDown,
  Clock,
  Loader2,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.js';
import { MAX_CHAT_LENGTH } from '../../hooks/useChat.js';
import { getUserInitials } from '../../utils/validation.js';

const NEAR_BOTTOM_THRESHOLD_PX = 64;

export default function FanChat({
  initialMessages = [],
  chatState = null,
  error = '',
  available = true,
  previewMode = false,
  embedded = false,
  mobileFullScreen = false,
  headingTag = 'h2',
}) {
  const Heading = headingTag;
  const { user, isAuthenticated } = useAuth();
  const inputId = useId();

  // Dev-only local preview state (never used in live production mode)
  const [previewMessages, setPreviewMessages] = useState(initialMessages);
  const [previewDraft, setPreviewDraft] = useState('');

  // Smart auto-scroll tracking
  const listRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const initialScrollDoneRef = useRef(false);
  const prevCountRef = useRef(0);
  const prevLastIdRef = useRef(null);
  const [unseenCount, setUnseenCount] = useState(0);

  useEffect(() => {
    if (previewMode) {
      setPreviewMessages(initialMessages);
    }
  }, [previewMode, initialMessages]);

  const isLiveMode = !previewMode && Boolean(chatState);
  const messages = isLiveMode ? chatState.messages : previewMessages;
  const loading = isLiveMode ? chatState.loading : false;
  const loadError = isLiveMode ? chatState.loadError : error;
  const draft = isLiveMode ? chatState.draft : previewDraft;
  const sending = isLiveMode ? chatState.sending : false;
  const sendError = isLiveMode ? chatState.sendError : null;
  const retryAfterSeconds = isLiveMode ? chatState.retryAfterSeconds : 0;
  const lastOwnMessageId = isLiveMode ? chatState.lastOwnMessageId : null;
  const isRateLimited = retryAfterSeconds > 0;
  const maxLength = isLiveMode ? MAX_CHAT_LENGTH : 240;

  const scrollToBottom = useCallback((behavior = 'auto') => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    isNearBottomRef.current = true;
    setUnseenCount(0);
  }, []);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_PX;
    isNearBottomRef.current = nearBottom;
    if (nearBottom && unseenCount > 0) {
      setUnseenCount(0);
    }
  };

  useEffect(() => {
    if (loading || messages.length === 0) {
      prevCountRef.current = messages.length;
      prevLastIdRef.current = null;
      return;
    }

    const latest = messages[messages.length - 1];
    const latestId = latest?.id || null;

    if (!initialScrollDoneRef.current) {
      initialScrollDoneRef.current = true;
      prevCountRef.current = messages.length;
      prevLastIdRef.current = latestId;
      scrollToBottom('auto');
      return;
    }

    const arrivedCount = messages.length - prevCountRef.current;
    const hasNewTail = latestId !== null && latestId !== prevLastIdRef.current;
    prevCountRef.current = messages.length;
    prevLastIdRef.current = latestId;

    if (!hasNewTail) {
      return;
    }

    const isOwnLatest = Boolean(lastOwnMessageId && latestId === lastOwnMessageId);
    if (isNearBottomRef.current || isOwnLatest) {
      scrollToBottom('auto');
    } else {
      setUnseenCount((prev) => prev + Math.max(1, arrivedCount));
    }
  }, [loading, messages, lastOwnMessageId, scrollToBottom]);

  const handleDraftChange = (event) => {
    const next = event.target.value;
    if (isLiveMode) {
      chatState.setDraft(next);
      if (sendError && sendError.kind !== 'rate_limit') {
        chatState.clearSendError();
      }
    } else {
      setPreviewDraft(next);
    }
  };

  const handleSend = async (event) => {
    event.preventDefault();
    if (!isAuthenticated || !available) return;

    if (isLiveMode) {
      const result = await chatState.sendMessage(draft);
      if (result?.ok) {
        // Scroll to bottom happens cleanly via lastOwnMessageId effect
        isNearBottomRef.current = true;
        setUnseenCount(0);
      }
      return;
    }

    const text = previewDraft.trim();
    if (!text) return;

    const now = new Date();
    const timestamp = `${String(now.getHours()).padStart(2, '0')}:${String(
      now.getMinutes()
    ).padStart(2, '0')}`;

    setPreviewMessages((prev) => [
      ...prev,
      {
        id: `local-${now.getTime()}`,
        userId: user.id,
        username: user.name,
        initials: getUserInitials(user.name),
        timestamp,
        text,
      },
    ]);
    setPreviewDraft('');
    isNearBottomRef.current = true;
  };

  const showCharCounter = isLiveMode && draft.length >= 240;

  return (
    <section
      aria-label="Fan chat"
      className={
        embedded
          ? 'flex flex-col'
          : mobileFullScreen
            ? 'flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111827]'
            : 'flex flex-col rounded-2xl border border-white/[0.08] bg-[#111827]'
      }
    >
      {!embedded && (
        <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <div className="flex items-center gap-2">
            <MessageCircle className="h-4 w-4 text-[#10B981]" aria-hidden="true" />
            <Heading className="text-sm font-semibold text-[#F8FAFC]">Fan Chat</Heading>
          </div>
          {available && (
            <span className="tabular-nums text-xs text-[#A8B5C7]">
              {messages.length} {messages.length === 1 ? 'msg' : 'msgs'}
            </span>
          )}
        </div>
      )}

      <div className={`relative flex flex-col ${mobileFullScreen ? 'min-h-0 flex-1' : ''}`}>
        {loading && messages.length === 0 ? (
          <div
            className={`flex flex-col items-center justify-center gap-2 px-4 py-10 text-center ${
              mobileFullScreen ? 'flex-1' : ''
            }`}
            role="status"
            aria-live="polite"
          >
            <Loader2 className="h-5 w-5 animate-spin text-[#10B981]" aria-hidden="true" />
            <p className="text-xs text-[#A8B5C7]">Loading fan chat...</p>
          </div>
        ) : loadError && messages.length === 0 ? (
          <div className={mobileFullScreen ? 'flex-1 overflow-y-auto p-4' : 'p-4'}>
            <div
              role="alert"
              className="flex flex-col gap-2.5 rounded-xl border border-[#F43F5E]/35 bg-[#F43F5E]/10 px-3 py-2.5 text-xs text-[#FDA4AF]"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{loadError}</span>
              </div>
              {isLiveMode && chatState.refresh && (
                <button
                  type="button"
                  onClick={chatState.refresh}
                  className="inline-flex min-h-[32px] w-fit items-center gap-1.5 rounded-lg border border-[#F43F5E]/40 bg-[#080D17] px-2.5 text-xs font-semibold text-[#FECDD3] transition-colors hover:bg-[#111827]"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Retry
                </button>
              )}
            </div>
          </div>
        ) : messages.length === 0 ? (
          <div
            className={`flex flex-col items-center justify-center px-4 py-8 text-center ${
              mobileFullScreen ? 'flex-1 overflow-y-auto' : ''
            }`}
          >
            <span className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] bg-[#0D1523] text-[#10B981]">
              <MessageCircle className="h-4 w-4" aria-hidden="true" />
            </span>
            <p className="text-sm font-semibold text-[#F8FAFC]">No messages yet</p>
            <p className="mt-1 max-w-[240px] text-xs leading-relaxed text-[#A8B5C7]">
              Be the first to share your thoughts on the match.
            </p>
          </div>
        ) : (
          <ul
            ref={listRef}
            onScroll={handleScroll}
            aria-live="polite"
            aria-relevant="additions"
            className={`scroll-thin space-y-2.5 overflow-y-auto px-4 py-3.5 ${
              mobileFullScreen ? 'min-h-0 flex-1' : 'max-h-72'
            }`}
          >
            {messages.map((msg) => {
              const isOwn = isAuthenticated && Boolean(user?.id) && user.id === msg.userId;
              return (
                <li
                  key={msg.id}
                  className={`flex items-start gap-2.5 rounded-xl px-2 py-1.5 ${
                    isOwn ? 'bg-[#10B981]/[0.08] ring-1 ring-inset ring-[#10B981]/20' : ''
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold ${
                      isOwn
                        ? 'border-[#10B981]/40 bg-[#10B981]/15 text-[#6EE7B7]'
                        : 'border-white/[0.08] bg-[#0D1523] text-[#F8FAFC]'
                    }`}
                    aria-hidden="true"
                  >
                    {msg.initials}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 items-baseline gap-1.5">
                        <span className="truncate text-xs font-semibold text-[#F8FAFC]">
                          {msg.username}
                        </span>
                        {isOwn && (
                          <span className="shrink-0 text-[10px] font-medium text-[#6EE7B7]">
                            You
                          </span>
                        )}
                      </span>
                      <span className="tabular-nums shrink-0 text-[11px] text-[#A8B5C7]">
                        {msg.timestamp}
                      </span>
                    </div>
                    <p className="mt-0.5 break-words text-[13px] leading-relaxed text-[#CBD5E1]">
                      {msg.text}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {unseenCount > 0 && messages.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center px-3">
            <button
              type="button"
              onClick={() => scrollToBottom('smooth')}
              className="pointer-events-auto inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-[#10B981]/40 bg-[#0D1523]/95 px-3 text-xs font-semibold text-[#6EE7B7] shadow-lg transition-colors hover:bg-[#10B981]/20"
            >
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {unseenCount} new {unseenCount === 1 ? 'message' : 'messages'} · Jump to latest
              </span>
            </button>
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-white/[0.08] p-3.5">
        {loadError && messages.length > 0 && (
          <div
            role="alert"
            className="mb-2.5 flex items-center justify-between gap-2 rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/10 px-2.5 py-1.5 text-[11px] text-[#FDE68A]"
          >
            <span className="truncate">{loadError}</span>
            {isLiveMode && chatState.refresh && (
              <button
                type="button"
                onClick={chatState.refresh}
                className="shrink-0 font-semibold text-[#FDE68A] underline-offset-2 hover:underline"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {sendError && (
          <div
            role="alert"
            className={`mb-2.5 flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs ${
              sendError.kind === 'rate_limit' || sendError.kind === 'unavailable'
                ? 'border-[#FBBF24]/35 bg-[#FBBF24]/10 text-[#FDE68A]'
                : 'border-[#F43F5E]/35 bg-[#F43F5E]/10 text-[#FDA4AF]'
            }`}
          >
            {sendError.kind === 'moderation' ? (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : sendError.kind === 'rate_limit' ? (
              <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="leading-snug">
              {sendError.kind === 'rate_limit' && retryAfterSeconds > 0
                ? `Rate limit reached (5 messages / 10s). Try again in ${retryAfterSeconds}s.`
                : sendError.message}
            </span>
          </div>
        )}

        {isAuthenticated ? (
          <>
            <form onSubmit={handleSend} className="flex items-center gap-2">
              <label htmlFor={inputId} className="sr-only">
                Write a chat message
              </label>
              <input
                id={inputId}
                type="text"
                value={draft}
                onChange={handleDraftChange}
                maxLength={maxLength}
                disabled={sending || !available}
                placeholder={
                  available
                    ? 'Share your match take...'
                    : 'Chat temporarily paused...'
                }
                autoComplete="off"
                className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 text-xs text-[#F8FAFC] placeholder-[#A8B5C7]/70 focus:border-[#10B981] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-[40px]"
              />
              <button
                type="submit"
                disabled={!draft.trim() || sending || isRateLimited || !available}
                aria-label={sending ? 'Sending chat message' : 'Send chat message'}
                className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-lg bg-[#10B981] text-[#080D17] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50 sm:h-[40px] sm:w-[40px]"
              >
                {sending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </form>
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#A8B5C7]">
              <span>
                {previewMode
                  ? 'Local preview only — messages stay in this browser.'
                  : sending
                    ? 'Checking message...'
                    : isRateLimited
                      ? `Cooldown active · ${retryAfterSeconds}s`
                      : 'Max 5 messages per 10s · AI moderated'}
              </span>
              {showCharCounter && (
                <span
                  className={`tabular-nums shrink-0 ${
                    draft.length >= maxLength ? 'text-[#F43F5E]' : 'text-[#A8B5C7]'
                  }`}
                >
                  {draft.length}/{maxLength}
                </span>
              )}
            </div>
          </>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-[#A8B5C7]">Log in to join the fan chat.</p>
            <Link
              to="/login"
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg border border-white/[0.1] bg-[#0D1523] px-3.5 text-xs font-semibold text-[#F8FAFC] transition-colors hover:border-[#10B981] hover:text-[#10B981] sm:min-h-[36px] sm:px-3"
            >
              Log in
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
