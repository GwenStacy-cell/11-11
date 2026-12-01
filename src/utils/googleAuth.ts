// Real Google Identity Services (GIS) authentication helper for Gmail sign-in

export interface GoogleUserAccount {
  sub: string;
  email: string;
  name: string;
  picture: string;
  emailVerified: boolean;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: {
            client_id: string;
            callback: (resp: { credential?: string }) => void;
            auto_select?: boolean;
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: Record<string, string | number | boolean>
          ) => void;
          prompt: () => void;
          disableAutoSelect: () => void;
        };
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; error?: string }) => void;
          }) => {
            requestAccessToken: (opts?: { prompt?: string }) => void;
          };
          revoke: (token: string, done: () => void) => void;
        };
      };
    };
  }
}

const CLIENT_ID_STORAGE_KEY = 'tenten_google_client_id';
const USER_GMAIL_STORAGE_KEY = 'tenten_google_account';
const DEFAULT_PUBLIC_GOOGLE_CLIENT_ID =
  '682705603567-67tms5f2nqolmk6gm2tfh3me6v4q7euo.apps.googleusercontent.com';

export function getGoogleClientId(): string {
  const envId = (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID;
  if (typeof envId === 'string' && envId.trim()) {
    return envId.trim();
  }
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (saved && saved.trim()) return saved.trim();
  }
  return DEFAULT_PUBLIC_GOOGLE_CLIENT_ID;
}

export function saveCustomGoogleClientId(clientId: string) {
  if (typeof window === 'undefined') return;
  const clean = clientId.trim();
  if (clean) {
    localStorage.setItem(CLIENT_ID_STORAGE_KEY, clean);
  } else {
    localStorage.removeItem(CLIENT_ID_STORAGE_KEY);
  }
}

export function getSavedGoogleAccount(): GoogleUserAccount | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(USER_GMAIL_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as GoogleUserAccount) : null;
  } catch {
    return null;
  }
}

export function saveGoogleAccount(account: GoogleUserAccount | null) {
  if (typeof window === 'undefined') return;
  if (account) {
    localStorage.setItem(USER_GMAIL_STORAGE_KEY, JSON.stringify(account));
  } else {
    localStorage.removeItem(USER_GMAIL_STORAGE_KEY);
  }
}

export async function hashEmailKey(email: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const bytes = new TextEncoder().encode(normalized);
    const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 32);
  }
  // Synchronous fallback hash if subtle crypto unavailable
  let h = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function decodeJwtPayload(jwt: string): Record<string, any> | null {
  try {
    const parts = jwt.split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = decodeURIComponent(
      atob(padded)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(json);
  } catch {
    return null;
  }
}

let scriptPromise: Promise<void> | null = null;

export function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.google?.accounts) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => {
        scriptPromise = null;
        reject(new Error('Failed to load Google Sign-In script'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Could not load Google Sign-In script. Check internet connection.'));
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

/**
 * Trigger real Google OAuth2 sign-in popup and fetch verified Gmail profile info.
 */
export async function signInWithGooglePopup(clientIdOverride?: string): Promise<GoogleUserAccount> {
  const clientId = (clientIdOverride || getGoogleClientId()).trim();
  if (!clientId) {
    throw new Error('GOOGLE_CLIENT_ID_MISSING');
  }

  await loadGoogleIdentityScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services did not initialize properly.');
  }

  return new Promise<GoogleUserAccount>((resolve, reject) => {
    try {
      const tokenClient = oauth2.initTokenClient({
        client_id: clientId,
        scope: 'openid email profile',
        callback: async (tokenResp) => {
          if (tokenResp.error || !tokenResp.access_token) {
            reject(new Error(tokenResp.error || 'Google sign-in was cancelled.'));
            return;
          }
          try {
            const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
              headers: { Authorization: `Bearer ${tokenResp.access_token}` },
            });
            if (!res.ok) {
              throw new Error('Failed to verify Google user profile.');
            }
            const info = await res.json();
            if (!info?.email) {
              throw new Error('Google account did not return an email address.');
            }
            const account: GoogleUserAccount = {
              sub: String(info.sub || info.email),
              email: String(info.email).toLowerCase(),
              name: String(info.name || info.given_name || info.email.split('@')[0]),
              picture: String(info.picture || ''),
              emailVerified: Boolean(info.email_verified ?? true),
            };
            saveGoogleAccount(account);
            resolve(account);
          } catch (err) {
            reject(err instanceof Error ? err : new Error('Failed to fetch Google account info.'));
          }
        },
      });
      tokenClient.requestAccessToken({ prompt: 'select_account' });
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to start Google sign-in.'));
    }
  });
}

export function signOutGoogleAccount() {
  saveGoogleAccount(null);
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch {}
}
