import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import Navbar from '../components/Navbar.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { fetchHealthStatus } from '../services/api.js';
import { getUserInitials } from '../utils/validation.js';

export default function LandingPage() {
  const { user, isAuthenticated, loading, sessionError, retrySession, logout } = useAuth();
  const [apiStatus, setApiStatus] = useState('checking');
  const [apiError, setApiError] = useState('');

  const checkBackend = useCallback(async (signal) => {
    setApiStatus('checking');
    setApiError('');

    try {
      await fetchHealthStatus({ signal });
      setApiStatus('connected');
    } catch (error) {
      if (error?.name === 'AbortError') {
        return;
      }
      setApiStatus('offline');
      setApiError(error?.message || 'Backend API unavailable');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    checkBackend(controller.signal);

    return () => controller.abort();
  }, [checkBackend]);

  return (
    <div className="min-h-screen bg-[#080F1A] text-[#F8FAFC] flex flex-col">
      <Navbar />

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-4 py-12 sm:px-6 sm:py-16">
        {sessionError && !isAuthenticated && (
          <div
            role="alert"
            className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <span>{sessionError}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={retrySession}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400/40 bg-[#080F1A] px-3 text-xs font-semibold text-amber-200 transition-colors hover:bg-[#111C2B]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry
              </button>
              <button
                type="button"
                onClick={logout}
                className="inline-flex min-h-[36px] items-center rounded-lg px-3 text-xs font-medium text-[#94A3B8] transition-colors hover:text-[#F8FAFC]"
              >
                Clear session
              </button>
            </div>
          </div>
        )}

        <section className="rounded-2xl border border-[#1E2D42] bg-[#111C2B] p-6 sm:p-10">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-widest text-[#10B981]">
              Live Cricket Match Centre
            </p>
            <h1 className="mt-3 text-3xl font-bold tracking-tight text-[#F8FAFC] sm:text-4xl">
              Krikbuzz Live
            </h1>
            <p className="mt-4 text-base leading-relaxed text-[#94A3B8]">
              A mobile-first cricket match centre built for real-time follow-along. Public visitors
              will be able to view live matches without signing in, while registered fans unlock
              personalized participation features as they roll out.
            </p>

            {loading ? (
              <div
                className="mt-8 inline-flex min-h-[44px] items-center gap-2.5 rounded-lg border border-[#1E2D42] bg-[#0C1524] px-4 text-sm text-[#94A3B8]"
                role="status"
                aria-live="polite"
              >
                <Loader2 className="h-4 w-4 animate-spin text-[#10B981]" aria-hidden="true" />
                Restoring your session...
              </div>
            ) : isAuthenticated ? (
              <div className="mt-8 rounded-xl border border-[#1E2D42] bg-[#0C1524] p-5">
                <div className="flex flex-wrap items-center gap-4">
                  <span
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#10B981]/15 text-sm font-bold text-[#10B981]"
                    aria-hidden="true"
                  >
                    {getUserInitials(user.name)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-lg font-semibold text-[#F8FAFC]">
                        Welcome back, {user.name}
                      </h2>
                      <span className="inline-flex items-center gap-1 rounded-md border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 text-xs font-medium capitalize text-[#10B981]">
                        {user.role === 'admin' ? (
                          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {user.role}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-sm text-[#94A3B8]">{user.email}</p>
                  </div>
                </div>
                <p className="mt-4 border-t border-[#1E2D42] pt-3 text-sm text-[#94A3B8]">
                  Your account is authenticated and ready for the live match dashboard coming next.
                </p>
              </div>
            ) : (
              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                <Link
                  to="/signup"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#10B981] px-6 text-sm font-semibold text-[#080F1A] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC]"
                >
                  Create account
                </Link>
                <Link
                  to="/login"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#1E2D42] bg-[#0C1524] px-6 text-sm font-medium text-[#F8FAFC] transition-colors hover:border-[#2A3E59] hover:bg-[#172538]"
                >
                  Log in
                </Link>
              </div>
            )}
          </div>
        </section>
      </main>

      <footer className="border-t border-[#1E2D42] bg-[#080F1A]">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 text-xs text-[#94A3B8] sm:px-6">
          <span>Krikbuzz Live</span>

          <div className="flex flex-wrap items-center gap-3" aria-live="polite">
            {apiStatus === 'checking' && (
              <span className="inline-flex items-center gap-1.5 text-[#94A3B8]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#10B981]" aria-hidden="true" />
                Checking API status
              </span>
            )}

            {apiStatus === 'connected' && (
              <span className="inline-flex items-center gap-1.5 text-[#10B981]">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                API connected
              </span>
            )}

            {apiStatus === 'offline' && (
              <>
                <span className="inline-flex items-center gap-1.5 text-red-400" title={apiError}>
                  <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  API disconnected
                </span>
                <button
                  type="button"
                  onClick={() => checkBackend()}
                  className="inline-flex items-center gap-1 rounded-md border border-[#1E2D42] bg-[#111C2B] px-2.5 py-1 text-xs font-medium text-[#F8FAFC] transition-colors hover:border-[#2A3E59]"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Retry
                </button>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
