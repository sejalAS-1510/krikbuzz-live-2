import { useCallback, useEffect, useState } from 'react';
import {
  fetchPushPublicKey,
  subscribeToWicketPush,
  unsubscribeFromWicketPush,
} from '../services/api.js';

const urlBase64ToUint8Array = (base64String) => {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
};

export const isWebPushSupported = () =>
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  'Notification' in window;

/**
 * Best-effort cleanup when a user logs out on a shared browser so the next
 * account never inherits stale wicket alerts from the previous user.
 */
export const cleanupPushOnLogout = async (token, matchId = 'demo') => {
  if (!isWebPushSupported()) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const existing = await registration?.pushManager?.getSubscription();
    if (!existing) {
      return;
    }
    const endpoint = existing.endpoint;
    if (token && endpoint) {
      await unsubscribeFromWicketPush(matchId, endpoint, token).catch(() => {});
    }
    await existing.unsubscribe().catch(() => {});
  } catch {
    // Logout must always succeed even if push APIs fail or user is offline
  }
};

/**
 * Manages browser-native Web Push subscription lifecycle for wicket alerts.
 * - Never requests notification permission automatically.
 * - Preserves subscription state across page reloads.
 * - Honest states for unsupported browsers, denied permissions, offline, and missing server config.
 */
export const usePushNotifications = ({ matchId = 'demo', token = null, isAuthenticated = false } = {}) => {
  const supported = isWebPushSupported();
  const [serverEnabled, setServerEnabled] = useState(null);
  const [publicKey, setPublicKey] = useState(null);
  const [permission, setPermission] = useState(() =>
    supported ? window.Notification.permission : 'unsupported'
  );
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const syncState = useCallback(async (signal) => {
    if (!supported) {
      setPermission('unsupported');
      setServerEnabled(false);
      setSubscribed(false);
      return;
    }

    setPermission(window.Notification.permission);

    try {
      const info = await fetchPushPublicKey({ signal });
      if (signal?.aborted) return;
      setServerEnabled(Boolean(info?.enabled && info?.publicKey));
      setPublicKey(info?.publicKey || null);
    } catch {
      if (signal?.aborted) return;
      // Do not mark unsupported on transient offline error; leave serverEnabled false until retry
      setServerEnabled(false);
      setPublicKey(null);
    }

    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const existing = await registration?.pushManager?.getSubscription();
      if (!signal?.aborted) {
        setSubscribed(Boolean(existing && isAuthenticated));
      }
    } catch {
      if (!signal?.aborted) {
        setSubscribed(false);
      }
    }
  }, [isAuthenticated, supported]);

  useEffect(() => {
    const controller = new AbortController();
    void syncState(controller.signal);
    return () => controller.abort();
  }, [syncState]);

  const enable = useCallback(async () => {
    setError('');

    if (!supported) {
      setError('Push notifications are not supported in this browser.');
      return { ok: false, reason: 'unsupported' };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('Connect to the internet to enable wicket alerts.');
      return { ok: false, reason: 'offline' };
    }
    if (!isAuthenticated || !token) {
      return { ok: false, reason: 'guest' };
    }
    if (!serverEnabled || !publicKey) {
      setError('Wicket push notifications are not configured on the server yet.');
      return { ok: false, reason: 'not_configured' };
    }
    if (window.Notification.permission === 'denied') {
      setPermission('denied');
      setError('Notifications are blocked in your browser settings.');
      return { ok: false, reason: 'denied' };
    }

    setBusy(true);
    try {
      let nextPermission = window.Notification.permission;
      if (nextPermission === 'default') {
        nextPermission = await window.Notification.requestPermission();
      }
      setPermission(nextPermission);

      if (nextPermission !== 'granted') {
        setError(
          nextPermission === 'denied'
            ? 'Notifications were blocked. You can enable them later in browser settings.'
            : 'Notification permission was dismissed.'
        );
        return { ok: false, reason: nextPermission };
      }

      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      await subscribeToWicketPush(matchId, subscription.toJSON(), token);
      setSubscribed(true);
      return { ok: true };
    } catch (err) {
      setError(err?.message || 'Unable to enable wicket alerts right now.');
      return { ok: false, reason: 'error' };
    } finally {
      setBusy(false);
    }
  }, [isAuthenticated, matchId, publicKey, serverEnabled, supported, token]);

  const disable = useCallback(async () => {
    setError('');
    if (!supported) return { ok: false };

    setBusy(true);
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const existing = await registration?.pushManager?.getSubscription();
      if (existing) {
        const endpoint = existing.endpoint;
        if (isAuthenticated && token && endpoint) {
          await unsubscribeFromWicketPush(matchId, endpoint, token).catch(() => {});
        }
        await existing.unsubscribe().catch(() => {});
      }
      setSubscribed(false);
      return { ok: true };
    } catch (err) {
      setError(err?.message || 'Unable to disable wicket alerts right now.');
      return { ok: false };
    } finally {
      setBusy(false);
    }
  }, [isAuthenticated, matchId, supported, token]);

  return {
    supported,
    serverEnabled,
    permission,
    subscribed,
    busy,
    error,
    setError,
    enable,
    disable,
    refresh: syncState,
  };
};
