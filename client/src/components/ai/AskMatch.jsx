import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  Mic,
  MicOff,
  Send,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { useVoiceAsk } from '../../hooks/useVoiceAsk.js';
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
  const abortRef = useRef(null);
  const submitRef = useRef(null);

  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleVoiceFinal = useCallback((transcript) => {
    void submitRef.current?.(transcript, { source: 'voice' });
  }, []);

  const voice = useVoiceAsk({
    lang: 'en-IN',
    unavailable,
    onFinalTranscript: handleVoiceFinal,
  });

  useEffect(
    () => () => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      inFlightRef.current = false;
    },
    []
  );

  const submitQuestion = async (rawQuestion, { source = 'text' } = {}) => {
    const trimmed = String(rawQuestion || '').trim();
    if (!trimmed || unavailable || loading || inFlightRef.current) return;

    if (trimmed.length > MAX_QUESTION_LENGTH) {
      setError(`Questions must be ${MAX_QUESTION_LENGTH} characters or fewer.`);
      return;
    }

    if (abortRef.current) {
      abortRef.current.abort();
    }

    voice.stopSpeaking();
    voice.setVoiceError('');
    if (source !== 'voice' && voice.listening) {
      voice.cancelListening();
    }

    inFlightRef.current = true;
    const isManualText = source === 'text';
    if (isManualText) {
      // Clear input immediately so the user can draft their next question while waiting
      setQuestion('');
    }
    setError('');
    setLoading(true);
    setAnswer(null);
    if (isManualText) {
      inputRef.current?.focus();
    }

    const shouldAutoSpeak = source === 'voice';

    if (isPreview) {
      window.setTimeout(() => {
        const sample = buildSampleAskAnswer(trimmed, match);
        setAnswer({ ...sample, question: trimmed, viaVoice: shouldAutoSpeak });
        if (shouldAutoSpeak && sample?.text) {
          voice.speak(sample.text);
        }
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
          viaVoice: shouldAutoSpeak,
        });
        // Speak automatically ONLY for voice-submitted questions where supported
        if (shouldAutoSpeak) {
          voice.speak(data.answer);
        }
      } else {
        setError('Received an unexpected response from the server.');
        if (isManualText) {
          setQuestion((prev) => (prev === '' ? trimmed : prev));
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError(err?.message || 'Unable to answer right now. Please try again.');
      if (isManualText) {
        setQuestion((prev) => (prev === '' ? trimmed : prev));
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        inFlightRef.current = false;
        setLoading(false);
      }
    }
  };

  submitRef.current = submitQuestion;

  const handleSubmit = (event) => {
    event.preventDefault();
    void submitQuestion(question, { source: 'text' });
  };

  const handleMicToggle = () => {
    if (unavailable) return;
    if (voice.listening) {
      voice.stopListening();
      return;
    }
    setError('');
    voice.startListening();
  };

  const handleSpeakerToggle = () => {
    if (!answer?.text) return;
    if (voice.speaking) {
      voice.stopSpeaking();
    } else {
      voice.speak(answer.text);
    }
  };

  const micDisabled = unavailable || loading || !voice.recognitionSupported;
  const micLabel = !voice.recognitionSupported
    ? 'Voice input not supported in this browser'
    : unavailable
      ? 'Voice input unavailable while offline'
      : voice.listening
        ? 'Stop listening and submit question'
        : 'Ask by voice';

  const renderMicButton = (sizeClass) => (
    <button
      type="button"
      onClick={handleMicToggle}
      disabled={micDisabled}
      aria-label={micLabel}
      aria-pressed={voice.recognitionSupported ? voice.listening : undefined}
      title={micLabel}
      className={`inline-flex shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A78BFA] disabled:cursor-not-allowed disabled:opacity-45 ${sizeClass} ${
        voice.listening
          ? 'border-[#F43F5E]/70 bg-[#F43F5E]/20 text-[#FDA4AF] hover:bg-[#F43F5E]/30'
          : 'border-white/[0.1] bg-[#0D1523] text-[#C4B5FD] hover:border-[#A78BFA]/55 hover:bg-[#172235] hover:text-[#F8FAFC]'
      }`}
    >
      {!voice.recognitionSupported ? (
        <MicOff className="h-4 w-4" aria-hidden="true" />
      ) : voice.listening ? (
        <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
      ) : (
        <Mic className="h-4 w-4" aria-hidden="true" />
      )}
    </button>
  );

  const renderVoiceStatus = () => {
    if (!voice.listening) return null;
    const liveTranscript = voice.interimTranscript || voice.finalTranscript;
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="voice-listening-status"
        className="flex items-start justify-between gap-2 rounded-xl border border-[#A78BFA]/40 bg-[#A78BFA]/10 px-3 py-2.5 text-xs text-[#E9D5FF]"
      >
        <div className="min-w-0 space-y-1">
          <p className="flex items-center gap-2 font-semibold text-[#F8FAFC]">
            <span
              className="h-2 w-2 shrink-0 rounded-full bg-[#F43F5E] motion-safe:animate-pulse"
              aria-hidden="true"
            />
            Listening…
          </p>
          <p className="break-words text-[11px] text-[#DDD6FE]">
            {liveTranscript || 'Speak your cricket question now.'}
          </p>
        </div>
        <button
          type="button"
          onClick={voice.cancelListening}
          aria-label="Cancel voice recording"
          className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md border border-white/[0.12] bg-[#0D1523] px-2 text-[11px] font-medium text-[#E9D5FF] hover:border-[#F43F5E]/50 hover:text-[#FDA4AF]"
        >
          <X className="h-3 w-3" aria-hidden="true" />
          Cancel
        </button>
      </div>
    );
  };

  const renderFeedback = () => (
    <>
      {unavailable && (
        <p role="status" className="text-xs leading-relaxed text-[#A8B5C7]">
          {unavailableMessage}
        </p>
      )}

      {!voice.recognitionSupported && !unavailable && (
        <p className="text-[11px] text-[#A8B5C7]">
          Voice input isn&apos;t supported in this browser — type your question below.
        </p>
      )}

      {renderVoiceStatus()}

      {voice.voiceError && !voice.listening && (
        <div
          role="alert"
          data-testid="voice-error"
          className="flex items-start gap-2 rounded-xl border border-[#FBBF24]/35 bg-[#FBBF24]/10 px-3 py-2 text-xs text-[#FDE68A]"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{voice.voiceError}</span>
        </div>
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
            <p className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-[#C4B5FD]">
              {answer.viaVoice && (
                <Mic className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span className="min-w-0 break-words">{answer.question}</span>
            </p>
          )}
          <p className="text-[13px] leading-relaxed text-[#F8FAFC]">{answer.text}</p>
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-[#A8B5C7]">{answer.source}</p>
            {voice.synthesisSupported && (
              <button
                type="button"
                onClick={handleSpeakerToggle}
                disabled={unavailable}
                aria-label={voice.speaking ? 'Stop speaking answer' : 'Read answer aloud'}
                aria-pressed={voice.speaking}
                className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#A78BFA] disabled:cursor-not-allowed disabled:opacity-45 ${
                  voice.speaking
                    ? 'border-[#A78BFA]/60 bg-[#A78BFA]/20 text-[#F8FAFC]'
                    : 'border-white/[0.1] bg-[#111827] text-[#C4B5FD] hover:border-[#A78BFA]/50 hover:text-[#F8FAFC]'
                }`}
              >
                {voice.speaking ? (
                  <>
                    <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                    Stop
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Speak
                  </>
                )}
              </button>
            )}
          </div>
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
                onClick={() => void submitQuestion(item, { source: 'chip' })}
                className="min-h-[40px] rounded-lg border border-white/[0.08] bg-[#0D1523] px-3 py-1.5 text-xs font-medium text-[#A8B5C7] transition-colors hover:border-[#A78BFA]/40 hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {item}
              </button>
            ))}
          </div>

          {renderFeedback()}

          {!unavailable && !loading && !voice.listening && !answer && !error && !voice.voiceError && (
            <p className="text-xs leading-relaxed text-[#A8B5C7]">
              Tap a suggested question, use the microphone, or type your own below. Answers use only stored match data.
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
          {renderMicButton('h-[44px] w-[44px]')}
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
            onClick={() => void submitQuestion(item, { source: 'chip' })}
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
        {renderMicButton('h-10 w-10')}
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
