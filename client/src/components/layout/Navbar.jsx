import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, Loader2, LogOut, Menu, Trophy, X } from 'lucide-react';
import Logo from '../Logo.jsx';
import { useAuth } from '../../hooks/useAuth.js';
import { getUserInitials } from '../../utils/validation.js';
import NotificationBell from './NotificationBell.jsx';

export default function Navbar({ onOpenLeaderboard = null }) {
  const { user, isAuthenticated, loading, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef(null);
  const profileBtnRef = useRef(null);
  const firstMenuItemRef = useRef(null);
  const mobilePanelRef = useRef(null);
  const mobileBtnRef = useRef(null);
  const location = useLocation();
  const navigate = useNavigate();

  const closeAll = () => {
    setMobileMenuOpen(false);
    setProfileOpen(false);
  };

  // Close menus on route change
  useEffect(() => {
    closeAll();
  }, [location.pathname]);

  // Desktop profile dropdown focus management, outside click & Escape restoration
  useEffect(() => {
    if (!profileOpen) return undefined;

    const focusTimer = window.setTimeout(() => {
      firstMenuItemRef.current?.focus();
    }, 0);

    const handleClickOutside = (event) => {
      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setProfileOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setProfileOpen(false);
        profileBtnRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [profileOpen]);

  // Mobile menu outside click, Escape, and body scroll lock
  useEffect(() => {
    if (!mobileMenuOpen) return undefined;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleClickOutside = (event) => {
      const insidePanel = mobilePanelRef.current?.contains(event.target);
      const insideBtn = mobileBtnRef.current?.contains(event.target);
      if (!insidePanel && !insideBtn) {
        setMobileMenuOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false);
        mobileBtnRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileMenuOpen]);

  const handleLogout = () => {
    logout();
    closeAll();
    navigate('/', { replace: true });
  };

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#080D17]/95 backdrop-blur-sm">
      <nav
        aria-label="Primary navigation"
        className="mx-auto flex h-[56px] w-full max-w-[1320px] items-center justify-between gap-4 px-3.5 sm:px-6 md:h-[64px]"
      >
        <div className="flex items-center gap-6">
          <Link to="/" onClick={closeAll} className="rounded-md py-1 pr-1">
            <Logo />
          </Link>

          <Link
            to="/"
            aria-current={location.pathname === '/' ? 'page' : undefined}
            className={`hidden items-center rounded-lg px-3 py-1.5 text-sm font-medium transition-colors sm:inline-flex ${
              location.pathname === '/'
                ? 'bg-[#172235] text-[#F8FAFC]'
                : 'text-[#A8B5C7] hover:text-[#F8FAFC]'
            }`}
          >
            Match Centre
          </Link>

          {onOpenLeaderboard && (
            <button
              type="button"
              onClick={onOpenLeaderboard}
              className="hidden items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-[#A8B5C7] transition-colors hover:bg-[#172235] hover:text-[#F8FAFC] md:inline-flex whitespace-nowrap"
            >
              <Trophy className="h-4 w-4 text-[#FBBF24]" aria-hidden="true" />
              Leaderboard
            </button>
          )}
        </div>

        {/* Desktop right actions */}
        <div className="hidden items-center gap-2.5 sm:flex">
          <NotificationBell matchId="demo" />

          {loading && (
            <span
              className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-white/[0.08] bg-[#111827] px-3 text-xs text-[#A8B5C7]"
              aria-live="polite"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#10B981]" aria-hidden="true" />
              Checking session
            </span>
          )}

          {!loading && isAuthenticated && (
            <div className="relative" ref={profileRef}>
              <button
                ref={profileBtnRef}
                type="button"
                onClick={() => setProfileOpen((prev) => !prev)}
                aria-expanded={profileOpen}
                aria-haspopup="menu"
                aria-label="Open account menu"
                className="inline-flex min-h-[40px] items-center gap-2.5 rounded-full border border-white/[0.08] bg-[#111827] py-1 pl-1.5 pr-3 text-sm font-medium text-[#F8FAFC] transition-colors hover:border-white/[0.16] hover:bg-[#172235]"
              >
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#10B981]/20 text-xs font-bold text-[#6EE7B7]"
                  aria-hidden="true"
                >
                  {getUserInitials(user.name)}
                </span>
                <span className="max-w-[140px] truncate">{user.name}</span>
                <ChevronDown
                  className={`h-4 w-4 text-[#A8B5C7] transition-transform ${
                    profileOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {profileOpen && (
                <div
                  role="menu"
                  aria-label="Account actions"
                  className="absolute right-0 mt-2 w-60 rounded-xl border border-white/[0.1] bg-[#172235] p-1.5 shadow-2xl"
                >
                  <div className="border-b border-white/[0.08] px-3 py-2.5">
                    <p className="truncate text-sm font-semibold text-[#F8FAFC]">{user.name}</p>
                    <p className="truncate text-xs text-[#A8B5C7]">{user.email}</p>
                    <span className="mt-1.5 inline-block rounded bg-[#0D1523] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[#10B981]">
                      {user.role}
                    </span>
                  </div>
                  <button
                    ref={firstMenuItemRef}
                    type="button"
                    role="menuitem"
                    onClick={handleLogout}
                    className="mt-1 flex min-h-[40px] w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-medium text-[#F8FAFC] transition-colors hover:bg-[#111827]"
                  >
                    <LogOut className="h-4 w-4 text-[#A8B5C7]" aria-hidden="true" />
                    Log out
                  </button>
                </div>
              )}
            </div>
          )}

          {!loading && !isAuthenticated && (
            <>
              <Link
                to="/login"
                aria-current={location.pathname === '/login' ? 'page' : undefined}
                className={`inline-flex min-h-[38px] items-center rounded-lg border px-4 text-sm font-medium transition-colors ${
                  location.pathname === '/login'
                    ? 'border-[#10B981] bg-[#111827] text-[#F8FAFC]'
                    : 'border-white/[0.1] text-[#F8FAFC] hover:border-white/[0.2] hover:bg-[#111827]'
                }`}
              >
                Log in
              </Link>
              <Link
                to="/signup"
                aria-current={location.pathname === '/signup' ? 'page' : undefined}
                className="inline-flex min-h-[38px] items-center rounded-lg bg-[#10B981] px-4 text-sm font-semibold text-[#080D17] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC]"
              >
                Sign up
              </Link>
            </>
          )}
        </div>

        {/* Mobile quick controls */}
        <div className="flex items-center gap-2 sm:hidden">
          <NotificationBell matchId="demo" mobile />

          <button
            ref={mobileBtnRef}
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-panel"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/[0.08] bg-[#111827] text-[#F8FAFC] transition-colors hover:bg-[#172235]"
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </nav>

      {/* Mobile overlay backdrop + panel */}
      {mobileMenuOpen && (
        <>
          <div
            className="fixed inset-x-0 top-[57px] bottom-0 z-40 bg-black/60 sm:hidden"
            aria-hidden="true"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div
            ref={mobilePanelRef}
            id="mobile-nav-panel"
            className="fixed inset-x-0 top-[57px] z-50 border-b border-white/[0.08] bg-[#111827] px-4 py-4 shadow-2xl sm:hidden"
          >
            <Link
              to="/"
              onClick={closeAll}
              aria-current={location.pathname === '/' ? 'page' : undefined}
              className="mb-2 flex min-h-[44px] items-center rounded-lg bg-[#172235] px-3.5 text-sm font-medium text-[#F8FAFC]"
            >
              Match Centre
            </Link>

            {onOpenLeaderboard && (
              <button
                type="button"
                onClick={() => {
                  closeAll();
                  onOpenLeaderboard();
                }}
                className="mb-3 flex min-h-[44px] w-full items-center gap-2 rounded-lg bg-[#0D1523] px-3.5 text-sm font-medium text-[#F8FAFC] transition-colors hover:bg-[#172235]"
              >
                <Trophy className="h-4 w-4 text-[#FBBF24]" aria-hidden="true" />
                Leaderboard
              </button>
            )}

            {loading && (
              <div className="flex min-h-[44px] items-center gap-2 text-sm text-[#A8B5C7]">
                <Loader2 className="h-4 w-4 animate-spin text-[#10B981]" aria-hidden="true" />
                Checking session
              </div>
            )}

            {!loading && isAuthenticated && (
              <div className="space-y-3">
                <div className="flex items-center gap-3 rounded-lg bg-[#0D1523] px-3.5 py-2.5">
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#10B981]/20 text-xs font-bold text-[#6EE7B7]"
                    aria-hidden="true"
                  >
                    {getUserInitials(user.name)}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#F8FAFC]">{user.name}</p>
                    <p className="truncate text-xs text-[#A8B5C7]">{user.email}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-white/[0.1] bg-[#080D17] px-4 text-sm font-medium text-[#F8FAFC]"
                >
                  <LogOut className="h-4 w-4 text-[#A8B5C7]" aria-hidden="true" />
                  Log out
                </button>
              </div>
            )}

            {!loading && !isAuthenticated && (
              <div className="grid grid-cols-2 gap-2.5">
                <Link
                  to="/login"
                  onClick={closeAll}
                  className="flex min-h-[44px] items-center justify-center rounded-lg border border-white/[0.1] bg-[#0D1523] px-3 text-sm font-medium text-[#F8FAFC]"
                >
                  Log in
                </Link>
                <Link
                  to="/signup"
                  onClick={closeAll}
                  className="flex min-h-[44px] items-center justify-center rounded-lg bg-[#10B981] px-3 text-sm font-semibold text-[#080D17]"
                >
                  Sign up
                </Link>
              </div>
            )}
          </div>
        </>
      )}
    </header>
  );
}
