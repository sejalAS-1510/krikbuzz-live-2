import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, BellOff, BellRing, Loader2, X } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.js';
import { usePushNotifications } from '../../hooks/usePushNotifications.js';

export default function NotificationBell({ matchId = 'demo', mobile = false }) {
  const { isAuthenticated, token } = useAuth();
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);

  const push = usePushNotifications({ matchId, token, isAuthenticated });

  useEffect(() => {
    if (!open) return undefined;

    const handleClickOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  const bellLabel = push.subscribed
    ? 'Wicket alerts enabled — manage notifications'
    : 'Wicket notification settings';

  const Icon = push.subscribed ? BellRing : !push.supported || push.permission === 'denied' ? BellOff : Bell;

  const sizeClass = mobile ? 'h-11 w-11' : 'h-10 w-10';

  return (
    <div className="relative" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          push.setError('');
          setOpen((prev) => !prev);
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={bellLabel}
        title={bellLabel}
        className={`relative inline-flex items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#10B981] ${sizeClass} ${
          push.subscribed
            ? 'border-[#10B981]/50 bg-[#10B981]/15 text-[#6EE7B7] hover:bg-[#10B981]/25'
            : 'border-white/[0.08] bg-[#111827] text-[#A8B5C7] hover:border-white/[0.16] hover:bg-[#172235] hover:text-[#F8FAFC]'
        }`}
      >
        <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
        {push.subscribed && (
          <span
            className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-[#10B981]"
            aria-hidden="true"
          />
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Wicket push notifications"
          className="fixed inset-x-3 top-[64px] z-50 rounded-xl border border-white/[0.1] bg-[#172235] p-4 shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-72"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-[#F8FAFC]">Wicket Alerts</p>
              <p className="mt-0.5 text-xs leading-relaxed text-[#A8B5C7]">
                Receive browser push alerts whenever a wicket falls in the live{' '}
                <strong className="font-semibold text-[#F8FAFC]">demo</strong> match.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              aria-label="Close notification settings"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#A8B5C7] hover:bg-[#111827] hover:text-[#F8FAFC]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-3 space-y-2.5 border-t border-white/[0.08] pt-3 text-xs">
            {!push.supported ? (
              <p className="text-[#A8B5C7]">
                Web Push notifications aren&apos;t supported in this browser.
              </p>
            ) : isOffline ? (
              <p className="text-[#FDE68A]">
                You&apos;re offline. Reconnect to change alert settings.
              </p>
            ) : !isAuthenticated ? (
              <div className="flex items-center justify-between gap-2">
                <p className="text-[#A8B5C7]">Log in to enable wicket alerts.</p>
                <Link
                  to="/login"
                  onClick={() => setOpen(false)}
                  className="inline-flex min-h-[36px] shrink-0 items-center rounded-lg bg-[#10B981] px-3 text-xs font-semibold text-[#080D17] hover:bg-[#059669] hover:text-[#F8FAFC]"
                >
                  Log in
                </Link>
              </div>
            ) : push.serverEnabled === false ? (
              <p className="text-[#A8B5C7]">
                Wicket push alerts aren&apos;t configured on this server yet.
              </p>
            ) : push.permission === 'denied' ? (
              <p className="text-[#FDE68A]">
                Notifications are blocked in your browser settings. Enable permission for this site to receive wicket alerts.
              </p>
            ) : push.subscribed ? (
              <div className="space-y-2">
                <p className="font-medium text-[#6EE7B7]">
                  Alerts are enabled for this device.
                </p>
                <button
                  type="button"
                  disabled={push.busy}
                  onClick={() => void push.disable()}
                  className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-white/[0.12] bg-[#0D1523] px-3 font-semibold text-[#F8FAFC] transition-colors hover:border-[#F43F5E]/50 hover:text-[#FDA4AF] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {push.busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  Disable alerts
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={push.busy || push.serverEnabled === null}
                onClick={() => void push.enable()}
                className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg bg-[#10B981] px-3 font-semibold text-[#080D17] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {push.busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Enable wicket alerts
              </button>
            )}

            {push.error && (
              <p role="alert" className="text-[11px] leading-snug text-[#FDE68A]">
                {push.error}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
