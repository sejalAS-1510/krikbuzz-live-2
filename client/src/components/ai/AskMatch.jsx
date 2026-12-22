import { useState } from 'react';
import { Loader2, Send, Sparkles } from 'lucide-react';
import { buildSampleAskAnswer } from '../../utils/matchHelpers.js';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'How many runs are needed?',
  'Who took the most wickets?',
];

export default function AskMatch({
  match,
  unavailable = false,
  unavailableMessage = 'Ask AI is coming soon — match Q&A will be available here shortly.',
  isPreview = false,
  embedded = false,
  mobileFullScreen = false,
}) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = (event) => {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || unavailable || loading) return;

    setLoading(true);
    setAnswer(null);

    // Local preview computation from the mock scorecard only (no external LLM call)
    window.setTimeout(() => {
      setAnswer(buildSampleAskAnswer(trimmed, match));
      setLoading(false);
    }, 250);
  };

  if (mobileFullScreen) {
    return (
      <section
        aria-label="Ask the Match AI assistant"
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111827]"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#A78BFA]/15 text-[#C4B5FD]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Ask the Match</h2>
          </div>
          {isPreview && (
            <span className="rounded bg-[#A78BFA]/15 px-2 py-0.5 text-[11px] font-medium text-[#C4B5FD]">
              Preview
            </span>
          )}
        </div>

        <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Suggested questions">
            {SUGGESTIONS.map((item) => (
              <button
                key={item}
                type="button"
                disabled={unavailable}
                onClick={() => setQuestion(item)}
                className="rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 py-1.5 text-xs font-medium text-[#A8B5C7] transition-colors hover:border-[#A78BFA]/40 hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {item}
              </button>
            ))}
          </div>

          {unavailable && (
            <p role="status" className="text-xs leading-relaxed text-[#A8B5C7]">
              {unavailableMessage}
            </p>
          )}

          {loading && (
            <p
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0D1523] px-3 py-2.5 text-xs text-[#A8B5C7]"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#A78BFA]" aria-hidden="true" />
              Checking preview scorecard...
            </p>
          )}

          {answer && !loading && (
            <div
              role="status"
              aria-live="polite"
              className="rounded-xl border border-[#A78BFA]/25 bg-[#0D1523] px-3.5 py-2.5"
            >
              <p className="text-[13px] leading-relaxed text-[#F8FAFC]">{answer.text}</p>
              <p className="mt-1.5 text-[11px] font-medium text-[#A8B5C7]">{answer.source}</p>
            </div>
          )}

          {!unavailable && !loading && !answer && (
            <p className="text-xs leading-relaxed text-[#A8B5C7]">
              Tap a suggested question or type your own below to explore the match.
            </p>
          )}
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex shrink-0 items-center gap-2 border-t border-white/[0.08] p-3.5"
        >
          <label htmlFor="ask-match-input" className="sr-only">
            Ask a question about this match
          </label>
          <input
            id="ask-match-input"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={unavailable}
            placeholder="Ask about scores, batters, or bowlers..."
            className="min-h-[42px] min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 text-xs text-[#F8FAFC] placeholder-[#A8B5C7]/65 focus:border-[#A78BFA] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={unavailable || loading || !question.trim()}
            aria-label="Send question"
            className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-lg bg-[#A78BFA] text-[#080D17] transition-colors hover:bg-[#9333EA] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </form>
      </section>
    );
  }

  return (
    <section
      aria-label="Ask the Match AI assistant"
      className={
        embedded
          ? 'p-4'
          : 'rounded-2xl border border-white/[0.08] bg-[#111827] p-4'
      }
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#A78BFA]/15 text-[#C4B5FD]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h2 className="text-sm font-semibold text-[#F8FAFC]">Ask the Match</h2>
        </div>
        {isPreview && (
          <span className="rounded bg-[#A78BFA]/15 px-2 py-0.5 text-[11px] font-medium text-[#C4B5FD]">
            Preview
          </span>
        )}
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Suggested questions">
        {SUGGESTIONS.map((item) => (
          <button
            key={item}
            type="button"
            disabled={unavailable}
            onClick={() => setQuestion(item)}
            className="rounded-lg border border-white/[0.08] bg-[#0D1523] px-2.5 py-1.5 text-xs font-medium text-[#A8B5C7] transition-colors hover:border-[#A78BFA]/40 hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {item}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="mt-3 flex items-center gap-2">
        <label htmlFor="ask-match-input" className="sr-only">
          Ask a question about this match
        </label>
        <input
          id="ask-match-input"
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          disabled={unavailable}
          placeholder="Ask about scores, batters, or bowlers..."
          className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 text-xs text-[#F8FAFC] placeholder-[#A8B5C7]/65 focus:border-[#A78BFA] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={unavailable || loading || !question.trim()}
          aria-label="Send question"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#A78BFA] text-[#080D17] transition-colors hover:bg-[#9333EA] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </form>

      {unavailable && (
        <p role="status" className="mt-3 text-xs leading-relaxed text-[#A8B5C7]">
          {unavailableMessage}
        </p>
      )}

      {loading && (
        <p
          role="status"
          aria-live="polite"
          className="mt-3 flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0D1523] px-3 py-2.5 text-xs text-[#A8B5C7]"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#A78BFA]" aria-hidden="true" />
          Checking preview scorecard...
        </p>
      )}

      {answer && !loading && (
        <div
          role="status"
          aria-live="polite"
          className="mt-3 rounded-xl border border-[#A78BFA]/25 bg-[#0D1523] px-3.5 py-2.5"
        >
          <p className="text-[13px] leading-relaxed text-[#F8FAFC]">{answer.text}</p>
          <p className="mt-1.5 text-[11px] font-medium text-[#A8B5C7]">{answer.source}</p>
        </div>
      )}
    </section>
  );
}
