import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Loader2, LogOut, Menu, X } from 'lucide-react';
import Logo from './Logo.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { getUserInitials } from '../utils/validation.js';

export default function Navbar() {
  const { user, isAuthenticated, loading, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  const closeMenu = () => setMobileMenuOpen(false);

  const handleLogout = () => {
    logout();
    closeMenu();
    navigate('/', { replace: true });
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[#1E2D42] bg-[#080F1A]">
      <nav
        aria-label="Primary navigation"
        className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-4 sm:px-6"
      >
        <Link
          to="/"
          onClick={closeMenu}
          className="rounded-md py-1 pr-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#10B981]"
        >
          <Logo />
        </Link>

        {/* Desktop actions */}
        <div className="hidden items-center gap-3 sm:flex">
          {loading && (
            <span
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#1E2D42] bg-[#111C2B] px-3.5 text-sm text-[#94A3B8]"
              aria-live="polite"
            >
              <Loader2 className="h-4 w-4 animate-spin text-[#10B981]" aria-hidden="true" />
              Checking session
            </span>
          )}

          {!loading && isAuthenticated && (
            <>
              <div className="flex min-w-0 items-center gap-2.5 rounded-lg border border-[#1E2D42] bg-[#111C2B] px-3 py-1.5">
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#10B981]/15 text-xs font-semibold text-[#10B981]"
                  aria-hidden="true"
                >
                  {getUserInitials(user.name)}
                </span>
                <span className="max-w-[160px] truncate text-sm font-medium text-[#F8FAFC]">
                  {user.name}
                </span>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#1E2D42] bg-[#111C2B] px-3.5 text-sm font-medium text-[#F8FAFC] transition-colors hover:border-[#2A3E59] hover:bg-[#172538]"
              >
                <LogOut className="h-4 w-4 text-[#94A3B8]" aria-hidden="true" />
                Log out
              </button>
            </>
          )}

          {!loading && !isAuthenticated && (
            <>
              <Link
                to="/login"
                aria-current={location.pathname === '/login' ? 'page' : undefined}
                className={`inline-flex min-h-[40px] items-center rounded-lg border px-4 text-sm font-medium transition-colors ${
                  location.pathname === '/login'
                    ? 'border-[#10B981] bg-[#111C2B] text-[#F8FAFC]'
                    : 'border-[#1E2D42] bg-transparent text-[#F8FAFC] hover:border-[#2A3E59] hover:bg-[#111C2B]'
                }`}
              >
                Log in
              </Link>
              <Link
                to="/signup"
                aria-current={location.pathname === '/signup' ? 'page' : undefined}
                className="inline-flex min-h-[40px] items-center rounded-lg bg-[#10B981] px-4 text-sm font-semibold text-[#080F1A] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC]"
              >
                Sign up
              </Link>
            </>
          )}
        </div>

        {/* Mobile menu button */}
        <button
          type="button"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
          aria-expanded={mobileMenuOpen}
          aria-controls="mobile-nav-panel"
          aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-[#1E2D42] bg-[#111C2B] text-[#F8FAFC] transition-colors hover:border-[#2A3E59] sm:hidden"
        >
          {mobileMenuOpen ? (
            <X className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Menu className="h-5 w-5" aria-hidden="true" />
          )}
        </button>
      </nav>

      {/* Mobile stacked panel */}
      {mobileMenuOpen && (
        <div
          id="mobile-nav-panel"
          className="border-t border-[#1E2D42] bg-[#111C2B] px-4 py-4 sm:hidden"
        >
          {loading && (
            <div className="flex min-h-[44px] items-center gap-2 text-sm text-[#94A3B8]">
              <Loader2 className="h-4 w-4 animate-spin text-[#10B981]" aria-hidden="true" />
              Checking session
            </div>
          )}

          {!loading && isAuthenticated && (
            <div className="space-y-3">
              <div className="flex items-center gap-3 rounded-lg border border-[#1E2D42] bg-[#0C1524] px-3 py-2.5">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#10B981]/15 text-xs font-semibold text-[#10B981]"
                  aria-hidden="true"
                >
                  {getUserInitials(user.name)}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#F8FAFC]">{user.name}</p>
                  <p className="truncate text-xs text-[#94A3B8]">{user.email}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-[#1E2D42] bg-[#080F1A] px-4 text-sm font-medium text-[#F8FAFC] transition-colors hover:border-[#2A3E59]"
              >
                <LogOut className="h-4 w-4 text-[#94A3B8]" aria-hidden="true" />
                Log out
              </button>
            </div>
          )}

          {!loading && !isAuthenticated && (
            <div className="flex flex-col gap-2.5">
              <Link
                to="/login"
                onClick={closeMenu}
                className="flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#1E2D42] bg-[#080F1A] px-4 text-sm font-medium text-[#F8FAFC] transition-colors hover:border-[#2A3E59]"
              >
                Log in
              </Link>
              <Link
                to="/signup"
                onClick={closeMenu}
                className="flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#10B981] px-4 text-sm font-semibold text-[#080F1A] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC]"
              >
                Sign up
              </Link>
            </div>
          )}
        </div>
      )}
    </header>
  );
}
