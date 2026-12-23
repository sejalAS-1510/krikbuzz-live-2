import { createContext, useCallback, useEffect, useMemo, useState } from 'react';
import { fetchCurrentUser, loginUser, signupUser } from '../services/api.js';
import { cleanupPushOnLogout } from '../hooks/usePushNotifications.js';

const TOKEN_STORAGE_KEY = 'krikbuzz_auth_token';

export const AuthContext = createContext(null);

const readStoredToken = () => {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

const writeStoredToken = (token) => {
  try {
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota or privacy-mode failures so auth still works in memory
  }
};

const clearStoredToken = () => {
  try {
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
};

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(() => readStoredToken());
  const [loading, setLoading] = useState(() => Boolean(readStoredToken()));
  const [sessionError, setSessionError] = useState('');

  const restoreSession = useCallback(async (signal) => {
    const storedToken = readStoredToken();

    if (!storedToken) {
      setUser(null);
      setToken(null);
      setSessionError('');
      setLoading(false);
      return;
    }

    setLoading(true);
    setSessionError('');

    try {
      const data = await fetchCurrentUser(storedToken, { signal });
      if (data?.user) {
        setUser(data.user);
        setToken(storedToken);
      } else {
        clearStoredToken();
        setUser(null);
        setToken(null);
      }
    } catch (error) {
      if (error?.name === 'AbortError') {
        return;
      }

      if (error?.status === 401) {
        clearStoredToken();
        setUser(null);
        setToken(null);
        setSessionError('');
      } else {
        // Keep the stored token on temporary network or server errors so the user can retry
        setUser(null);
        setToken(null);
        setSessionError(
          error?.message || 'Unable to verify your session right now. Please try again.'
        );
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    restoreSession(controller.signal);

    return () => controller.abort();
  }, [restoreSession]);

  const login = useCallback(async (credentials) => {
    const data = await loginUser(credentials);
    writeStoredToken(data.token);
    setToken(data.token);
    setUser(data.user);
    setSessionError('');
    setLoading(false);
    return data.user;
  }, []);

  const signup = useCallback(async (details) => {
    const data = await signupUser(details);
    writeStoredToken(data.token);
    setToken(data.token);
    setUser(data.user);
    setSessionError('');
    setLoading(false);
    return data.user;
  }, []);

  const logout = useCallback(() => {
    const activeToken = token || readStoredToken();
    void cleanupPushOnLogout(activeToken, 'demo');
    clearStoredToken();
    setToken(null);
    setUser(null);
    setSessionError('');
    setLoading(false);
  }, [token]);

  const retrySession = useCallback(() => restoreSession(), [restoreSession]);

  const value = useMemo(
    () => ({
      user,
      token,
      isAuthenticated: Boolean(user),
      loading,
      sessionError,
      retrySession,
      login,
      signup,
      logout,
    }),
    [user, token, loading, sessionError, retrySession, login, signup, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
