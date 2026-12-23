import { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, Loader2, Send, Sparkles } from 'lucide-react';
import { askMatchQuestion } from '../../services/api.js';
import { buildSampleAskAnswer } from '../../utils/matchHelpers.js';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'Who took the most wickets?',
  'How many runs are needed?',
  'Current score & run rate',
  'Extras & boundaries',
];

const MAX_QUESTION_LENGTH = 300;

export default function AskMatch({
  match,
  matchId = 'demo',
  unavailable = false,
  unavailableMessage = 'Ask AI is paused while offline.',
  isPreview = false,
  embedded = false,
  mobileFullScreen = false,
  headingTag = 'h2',
}) {
  const Heading = headingTag;
  const inputId = useId();
  const inputRef = useRef(null);
  const inFlightRef = useRef(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const abortRef = useRef(null);

  useEffect(
    () => () => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      inFlightRef.current = false;
    },
    []
  );

  const submitQuestion = async (rawQuestion) => {
    const trimmed = String(rawQuestion || '').trim();
    if (!trimmed || unavailable || loading || inFlightRef.current) return;

    if (trimmed.length > MAX_QUESTION_LENGTH) {
      setError(`Questions must be ${MAX_QUESTION_LENGTH} characters or fewer.`);
      return;
    }

    if (abortRef.current) {
      abortRef.current.abort();
    }

    inFlightRef.current = true;
    // Clear input immediately so the user can draft their next question while waiting
    setQuestion('');
    setError('');
    setLoading(true);
    setAnswer(null);
    inputRef.current?.focus();

    if (isPreview) {
      window.setTimeout(() => {
        setAnswer(buildSampleAskAnswer(trimmed, match));
        inFlightRef.current = false;
        setLoading(false);
      }, 200);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const data = await askMatchQuestion(matchId, trimmed, { signal: controller.signal });
      if (controller.signal.aborted) return;

      if (typeof data?.answer === 'string' && data.answer.trim()) {
        setAnswer({
          text: data.answer,
          question: trimmed,
          source: 'Grounded in stored match data',
        });
      } else {
        setError('Received an unexpected response from the server.');
        setQuestion((prev) => (prev === '' ? trimmed : prev));
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError(err?.message || 'Unable to answer right now. Please try again.');
      setQuestion((prev) => (prev === '' ? trimmed : prev));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        inFlightRef.current = false;
        setLoading(false);
      }
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    void submitQuestion(question);
  };

  const renderFeedback = () => (
    <>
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
          {isPreview ? 'Checking preview scorecard...' : 'Checking live match data...'}
        </p>
      )}

      {error && !loading && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-[#F43F5E]/35 bg-[#F43F5E]/10 px-3 py-2.5 text-xs text-[#FDA4AF]"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {answer && !loading && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#A78BFA]/25 bg-[#0D1523] px-3.5 py-2.5"
        >
          {answer.question && (
            <p className="mb-1 text-[11px] font-medium text-[#C4B5FD]">{answer.question}</p>
          )}
          <p className="text-[13px] leading-relaxed text-[#F8FAFC]">{answer.text}</p>
          <p className="mt-1.5 text-[11px] font-medium text-[#A8B5C7]">{answer.source}</p>
        </div>
      )}
    </>
  );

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
            <Heading className="text-sm font-semibold text-[#F8FAFC]">Ask the Match</Heading>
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
                disabled={unavailable || loading}
                onClick={() => void submitQuestion(item)}
                className="min-h-[40px] rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 py-1.5 text-xs font-medium text-[#A8B5C7] transition-colors hover:border-[#A78BFA]/40 hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {item}
              </button>
            ))}
          </div>

          {renderFeedback()}

          {!unavailable && !loading && !answer && !error && (
            <p className="text-xs leading-relaxed text-[#A8B5C7]">
              Tap a suggested question or type your own below. Answers use only stored match data.
            </p>
          )}
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex shrink-0 items-center gap-2 border-t border-white/[0.08] p-3.5"
        >
          <label htmlFor={inputId} className="sr-only">
            Ask a question about this match
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            value={question}
            maxLength={MAX_QUESTION_LENGTH}
            onChange={(e) => {
              setQuestion(e.target.value);
              if (error) setError('');
            }}
            disabled={unavailable}
            placeholder="Ask about scores, batters, or bowlers..."
            className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 text-xs text-[#F8FAFC] placeholder-[#A8B5C7]/65 focus:border-[#A78BFA] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={unavailable || loading || !question.trim()}
            aria-label="Send question"
            className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-lg bg-[#A78BFA] text-[#080D17] transition-colors hover:bg-[#9333EA] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-45"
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
            disabled={unavailable || loading}
            onClick={() => void submitQuestion(item)}
            className="rounded-lg border border-white/[0.08] bg-[#0D1523] px-2.5 py-1.5 text-xs font-medium text-[#A8B5C7] transition-colors hover:border-[#A78BFA]/40 hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {item}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="mt-3 flex items-center gap-2">
        <label htmlFor={inputId} className="sr-only">
          Ask a question about this match
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          value={question}
          maxLength={MAX_QUESTION_LENGTH}
          onChange={(e) => {
            setQuestion(e.target.value);
            if (error) setError('');
          }}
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

      <div className="mt-3 space-y-2.5">{renderFeedback()}</div>
    </section>
  );
}
