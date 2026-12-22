import { useEffect, useRef } from 'react';
import { Trophy, X } from 'lucide-react';
import Leaderboard from './Leaderboard.jsx';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function LeaderboardModal({
  open,
  onClose,
  entries = [],
  loading = false,
  error = '',
  onRetry = null,
  isPreview = false,
}) {
  const dialogRef = useRef(null);
  const closeBtnRef = useRef(null);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    previousFocusRef.current = document.activeElement;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Focus the close control immediately for keyboard users
    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 0);

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = [...dialogRef.current.querySelectorAll(FOCUSABLE_SELECTOR)];
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center sm:items-stretch sm:justify-end"
      role="presentation"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/65 backdrop-blur-[2px]"
        aria-hidden="true"
        onClick={onClose}
      />

      {/* Drawer (desktop right slide-over / mobile sheet) */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="leaderboard-modal-title"
        className="relative z-10 flex max-h-[85vh] w-full flex-col rounded-t-2xl border border-white/[0.1] bg-[#111827] shadow-2xl sm:h-full sm:max-h-none sm:max-w-md sm:rounded-none sm:border-y-0 sm:border-r-0"
      >
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FBBF24]/15 text-[#FBBF24]">
              <Trophy className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2
                id="leaderboard-modal-title"
                className="text-base font-bold text-[#F8FAFC]"
              >
                Leaderboard
              </h2>
              <p className="text-xs text-[#A8B5C7]">
                {isPreview ? 'Preview standings' : 'Top match predictors'}
              </p>
            </div>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close leaderboard"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#0D1523] text-[#A8B5C7] transition-colors hover:bg-[#172235] hover:text-[#F8FAFC]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="scroll-thin flex-1 overflow-y-auto">
          <Leaderboard
            entries={entries}
            loading={loading}
            error={error}
            onRetry={onRetry}
            embedded
          />
        </div>

        <div className="border-t border-white/[0.08] bg-[#0D1523]/70 px-5 py-3 text-xs text-[#A8B5C7]">
          Scoring: <strong className="text-[#F8FAFC]">+10</strong> exact bucket ·{' '}
          <strong className="text-[#F8FAFC]">+3</strong> adjacent bucket
        </div>
      </div>
    </div>
  );
}
