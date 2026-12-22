import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Loader2 } from 'lucide-react';
import Navbar from '../components/layout/Navbar.jsx';
import FormInput from '../components/FormInput.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { validateLoginForm } from '../utils/validation.js';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [values, setValues] = useState({ email: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setValues((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name]) {
      setFieldErrors((prev) => ({ ...prev, [name]: '' }));
    }
    if (serverError) {
      setServerError('');
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setServerError('');

    const { errors, isValid, payload } = validateLoginForm(values);
    setFieldErrors(errors);
    if (!isValid) {
      return;
    }

    setSubmitting(true);
    try {
      await login(payload);
      navigate('/', { replace: true });
    } catch (error) {
      setServerError(error?.message || 'Unable to log in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#080F1A] text-[#F8FAFC] flex flex-col">
      <Navbar />

      <main className="mx-auto flex w-full max-w-md flex-1 items-center px-4 py-10 sm:py-16">
        <section className="w-full rounded-2xl border border-[#1E2D42] bg-[#111C2B] p-6 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-[#F8FAFC]">Log in</h1>
          <p className="mt-1.5 text-sm text-[#94A3B8]">
            Sign in to your Krikbuzz Live account.
          </p>

          {serverError && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-2.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-3 text-sm text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
              <span>{serverError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
            <FormInput
              id="login-email"
              name="email"
              label="Email address"
              type="email"
              autoComplete="email"
              placeholder="fan@example.com"
              value={values.email}
              onChange={handleChange}
              error={fieldErrors.email}
              disabled={submitting}
              required
            />

            <FormInput
              id="login-password"
              name="password"
              label="Password"
              type="password"
              autoComplete="current-password"
              placeholder="Enter your password"
              value={values.password}
              onChange={handleChange}
              error={fieldErrors.password}
              disabled={submitting}
              required
            />

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#10B981] px-4 text-sm font-semibold text-[#080F1A] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-65"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Logging in...
                </>
              ) : (
                'Log in'
              )}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-[#94A3B8]">
            New to Krikbuzz Live?{' '}
            <Link
              to="/signup"
              className="font-medium text-[#10B981] underline-offset-4 hover:underline"
            >
              Create an account
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}
