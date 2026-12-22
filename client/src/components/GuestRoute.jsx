import { Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import Navbar from './layout/Navbar.jsx';
import { useAuth } from '../hooks/useAuth.js';

export default function GuestRoute({ children }) {
  const { isAuthenticated, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#080F1A] text-[#F8FAFC]">
        <Navbar />
        <main className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md items-center justify-center px-4">
          <div
            className="flex items-center gap-3 rounded-xl border border-[#1E2D42] bg-[#111C2B] px-5 py-4 text-sm text-[#94A3B8]"
            role="status"
            aria-live="polite"
          >
            <Loader2 className="h-4 w-4 animate-spin text-[#10B981]" aria-hidden="true" />
            Verifying your session...
          </div>
        </main>
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  return children;
}
