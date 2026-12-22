import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, MessageCircle, Send } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.js';
import { getUserInitials } from '../../utils/validation.js';

export default function FanChat({
  initialMessages = [],
  error = '',
  available = true,
  embedded = false,
  mobileFullScreen = false,
}) {
  const { user, isAuthenticated } = useAuth();
  const [messages, setMessages] = useState(initialMessages);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    setMessages(initialMessages);
  }, [initialMessages]);

  const handleSend = (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !available || !isAuthenticated) return;

    const now = new Date();
    const timestamp = `${String(now.getHours()).padStart(2, '0')}:${String(
      now.getMinutes()
    ).padStart(2, '0')}`;

    setMessages((prev) => [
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
    setDraft('');
  };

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
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Fan Chat</h2>
          </div>
          {available && (
            <span className="tabular-nums text-xs text-[#A8B5C7]">{messages.length} msgs</span>
          )}
        </div>
      )}

      {error ? (
        <div className={mobileFullScreen ? 'flex-1 overflow-y-auto p-4' : ''}>
          <div
            role="alert"
            className={`${mobileFullScreen ? '' : 'm-4'} flex items-start gap-2 rounded-xl border border-[#F43F5E]/35 bg-[#F43F5E]/10 px-3 py-2.5 text-xs text-[#FDA4AF]`}
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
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
          <p className="text-sm font-semibold text-[#F8FAFC]">
            {available ? 'No messages yet' : 'Fan chat opens soon'}
          </p>
          <p className="mt-1 max-w-[240px] text-xs leading-relaxed text-[#A8B5C7]">
            {available
              ? 'Be the first to share your thoughts on the match.'
              : 'Live fan conversation will be available here shortly.'}
          </p>
        </div>
      ) : (
        <ul
          className={`scroll-thin space-y-3 overflow-y-auto px-4 py-3.5 ${
            mobileFullScreen ? 'min-h-0 flex-1' : 'max-h-72'
          }`}
        >
          {messages.map((msg) => (
            <li key={msg.id} className="flex items-start gap-2.5">
              <span
                className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/[0.08] bg-[#0D1523] text-[10px] font-semibold text-[#F8FAFC]"
                aria-hidden="true"
              >
                {msg.initials}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-[#F8FAFC]">
                    {msg.username}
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
          ))}
        </ul>
      )}

      <div className="shrink-0 border-t border-white/[0.08] p-3.5">
        {!available ? (
          <div className="space-y-2.5">
            {!isAuthenticated ? (
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-[#A8B5C7]">Log in to join the conversation.</p>
                <Link
                  to="/login"
                  className="inline-flex min-h-[34px] shrink-0 items-center rounded-lg border border-white/[0.1] bg-[#0D1523] px-3 text-xs font-semibold text-[#F8FAFC] transition-colors hover:border-[#10B981] hover:text-[#10B981]"
                >
                  Log in
                </Link>
              </div>
            ) : (
              <form
                onSubmit={(e) => e.preventDefault()}
                className="flex items-center gap-2"
                aria-label="Chat composer (unavailable)"
              >
                <label htmlFor="fan-chat-input" className="sr-only">
                  Write a chat message
                </label>
                <input
                  id="fan-chat-input"
                  type="text"
                  disabled
                  placeholder="Fan chat opening soon..."
                  className="min-h-[38px] min-w-0 flex-1 cursor-not-allowed rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 text-xs text-[#F8FAFC] placeholder-[#A8B5C7]/60 opacity-60"
                />
                <button
                  type="submit"
                  disabled
                  aria-label="Send chat message"
                  className="inline-flex h-[38px] w-[38px] shrink-0 cursor-not-allowed items-center justify-center rounded-lg bg-[#10B981]/25 text-[#6EE7B7]/60"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </form>
            )}
          </div>
        ) : isAuthenticated ? (
          <>
            <form onSubmit={handleSend} className="flex items-center gap-2">
              <label htmlFor="fan-chat-input" className="sr-only">
                Write a chat message
              </label>
              <input
                id="fan-chat-input"
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={240}
                placeholder="Share your match take..."
                className="min-h-[38px] min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 text-xs text-[#F8FAFC] placeholder-[#A8B5C7]/70 focus:border-[#10B981] focus:outline-none"
              />
              <button
                type="submit"
                disabled={!draft.trim()}
                aria-label="Send chat message"
                className="inline-flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-lg bg-[#10B981] text-[#080D17] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </form>
            <p className="mt-1.5 text-[11px] text-[#A8B5C7]">
              Local preview only — messages stay in this browser.
            </p>
          </>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-[#A8B5C7]">Log in to join the fan chat.</p>
            <Link
              to="/login"
              className="inline-flex min-h-[34px] shrink-0 items-center rounded-lg border border-white/[0.1] bg-[#0D1523] px-3 text-xs font-semibold text-[#F8FAFC] transition-colors hover:border-[#10B981] hover:text-[#10B981]"
            >
              Log in
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
