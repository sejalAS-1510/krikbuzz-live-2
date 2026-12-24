export class ApiError extends Error {
  constructor(message, { status = 0, isNetworkError = false, retryAfterSeconds = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.isNetworkError = isNetworkError;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const parseJsonSafely = async (response) => {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return null;
  }

  try {
    return await response.json();
  } catch {
    return null;
  }
};

const apiRequest = async (path, { method = 'GET', body, token, signal } = {}) => {
  const headers = {
    Accept: 'application/json',
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error;
    }
    throw new ApiError('Unable to reach the server. Please check your connection and try again.', {
      isNetworkError: true,
    });
  }

  const data = await parseJsonSafely(response);

  if (!response.ok) {
    const message = data?.error || `Request failed with HTTP ${response.status}.`;
    const rawRetryAfter = response.headers.get('retry-after');
    const parsedRetry = rawRetryAfter ? Number.parseInt(rawRetryAfter, 10) : NaN;
    const retryAfterSeconds =
      Number.isInteger(parsedRetry) && parsedRetry > 0 ? parsedRetry : null;
    throw new ApiError(message, { status: response.status, retryAfterSeconds });
  }

  return data;
};

export const fetchHealthStatus = async ({ signal } = {}) => {
  const data = await apiRequest('/api/health', { signal });

  if (data?.status !== 'ok') {
    throw new ApiError('Unexpected health check response payload.');
  }

  return data;
};

export const signupUser = ({ name, email, password }, { signal } = {}) =>
  apiRequest('/api/auth/signup', {
    method: 'POST',
    body: { name, email, password },
    signal,
  });

export const loginUser = ({ email, password }, { signal } = {}) =>
  apiRequest('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    signal,
  });

export const fetchCurrentUser = (token, { signal } = {}) =>
  apiRequest('/api/auth/me', {
    token,
    signal,
  });

export const fetchMatchSnapshot = (matchId = 'demo', { signal } = {}) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}`, { signal });

export const fetchMatchBallsSince = (matchId = 'demo', since = 0, { signal } = {}) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`, { signal });

export const fetchMatchLeaderboard = (matchId = 'demo', { signal } = {}) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`, { signal });

export const fetchMyPredictions = (matchId = 'demo', token, { signal } = {}) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions/me`, {
    token,
    signal,
  });

export const submitMatchPrediction = (
  matchId = 'demo',
  { innings, over, bucket },
  token,
  { signal } = {}
) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
    method: 'POST',
    body: { innings, over, bucket },
    token,
    signal,
  });

export const fetchChatMessages = (matchId = 'demo', { signal } = {}) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat`, { signal });

export const sendChatMessage = (matchId = 'demo', text, token, { signal } = {}) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
    method: 'POST',
    body: { text },
    token,
    signal,
  });

export const askMatchQuestion = (matchId = 'demo', question, { signal } = {}) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: 'POST',
    body: { question },
    signal,
  });

export const fetchMatchSummaries = (matchId = 'demo', { signal } = {}) =>
  apiRequest(`/api/matches/${encodeURIComponent(matchId)}/summaries`, { signal });

export const fetchPushPublicKey = ({ signal } = {}) =>
  apiRequest('/api/push/public-key', { signal });

export const fetchPushStatus = (matchId = 'demo', token, { signal } = {}) =>
  apiRequest(`/api/push/status?matchId=${encodeURIComponent(matchId)}`, {
    token,
    signal,
  });

export const subscribeToWicketPush = (matchId = 'demo', subscription, token, { signal } = {}) =>
  apiRequest('/api/push/subscriptions', {
    method: 'POST',
    body: { matchId, subscription },
    token,
    signal,
  });

export const unsubscribeFromWicketPush = (matchId = 'demo', endpoint, token, { signal } = {}) =>
  apiRequest('/api/push/subscriptions', {
    method: 'DELETE',
    body: { matchId, endpoint },
    token,
    signal,
  });

/**
 * Builds a same-origin native WebSocket URL dynamically from window.location
 * so dev (Vite proxy) and production (HTTPS/WSS reverse proxy) require zero hardcoded URLs.
 */
export const buildMatchWebSocketUrl = (matchId = 'demo', since = 0) => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({
    matchId,
    since: String(since),
  });
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
};
