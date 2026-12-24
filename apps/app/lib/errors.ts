import { ApiError } from '@scrosync/core';
import { TransportError, type TransportErrorKind } from '../bridge/protocol';

/** What the user can do about each server error code. Codes not listed here fall back to a message by HTTP status. */
const BY_CODE: Record<string, string> = {
  INVALID_CREDENTIALS: 'Wrong email or password.',
  EMAIL_TAKEN: 'An account with this email already exists. Sign in instead.',
  INVALID_INVITE: 'This server needs a valid invite code.',
  REGISTRATION_CLOSED: 'This server is not accepting new accounts.',
  RATE_LIMITED: 'Too many tries. Wait a minute, then try again.',
  PAYLOAD_TOO_LARGE: 'This is too much data for one request. Make your largest list or note smaller, then sync again.',
  PASSWORD_RESET_UNAVAILABLE: 'This server cannot send email. Ask the person who runs it to reset your password.',
  INVALID_RESET_TOKEN: 'This link has expired or was already used. Ask for a new one.',
  UNAUTHORIZED: 'Your session ended. Sign in again.',
  INVALID_REFRESH_TOKEN: 'Your session ended. Sign in again.',
  REFRESH_TOKEN_EXPIRED: 'Your session ended. Sign in again.',
  TOKEN_REUSE_DETECTED: 'Your session ended for safety. Sign in again.',
  E2EE_LOCKED: 'Enter your passphrase in Settings to sync.',
  PRIVACY_MODE_CHANGED: 'Strict E2EE was turned on from another device. Sync again to send your library encrypted.',
  BILLING_REQUIRED: 'Your hosted access has ended. Choose a plan to sync again.',
  BILLING_UNAVAILABLE: 'Payments are not set up on this server.',
  BILLING_PROVIDER_ERROR: 'The payment provider did not respond. Nothing was charged. Try again in a few minutes.',
  BILLING_PROVIDER_UNAVAILABLE: 'The payment provider did not respond. Nothing was charged. Try again in a few minutes.',
  NO_BILLING_ACCOUNT: 'There is no web subscription on this account.',
  ALREADY_LIFETIME: 'This account already has lifetime access.',
  ALREADY_SUBSCRIBED: 'You already have a plan. Change or cancel it first, in Manage billing or in the store where you bought it.',
  PLAN_CANCEL_FAILED: 'Your account was not deleted, because the payment provider did not confirm that your plan is cancelled. Try again in a few minutes.',
  ACCOUNT_EMAIL_MISSING: 'This account has no email address, so it cannot pay on the web.',
  TRACKER_NOT_CONFIGURED: 'This server is not set up for that tracker.',
  UPSTREAM_ERROR: 'The other service did not respond. Check its address and try again.',
  SYNC_RUNNING: 'This connection is syncing right now. Look again in a few minutes.',
  E2EE_ENABLED: 'Not available in Strict E2EE: the server cannot read your library there.',
  PRIVATE_ADDRESS: 'This server can only reach media servers on a public address, not ones on your home network.',
  INVALID_BASE_URL: 'Check the server address. It must start with http:// or https://.',
  EXTERNAL_USER_ID_REQUIRED: 'Enter your user id on that server.',
  CREDENTIALS_UNREADABLE: 'The saved sign-in for this connection cannot be read. Remove it and connect again.',
  CONNECTION_NOT_FOUND: 'This connection no longer exists. Pull to refresh.',
  TOKEN_NOT_FOUND: 'This token no longer exists. Pull to refresh.',
};

const BY_TRANSPORT: Partial<Record<TransportErrorKind, string>> = {
  unavailable: 'The ScroSync browser extension is not installed.',
  not_granted: 'Allow access to this service in the ScroSync extension, then try again.',
  signed_out: 'Sign in to this service again.',
  timeout: 'The service took too long to answer. Try again.',
  backgrounded: 'The sync stopped because ScroSync was not in front. Try again.',
  security: 'The sync stopped because the page asked for something ScroSync does not allow.',
};

const OFFLINE = /failed to fetch|networkerror|network request failed|load failed/i;

/** Short code kept for diagnostics and for screens that react to one error. */
export const errorCode = (e: unknown): string => (e instanceof ApiError ? e.code : e instanceof Error ? e.message : String(e));

/** The sentence shown to the user. Messages the app wrote itself pass through. */
export function errorText(e: unknown): string {
  if (e instanceof TransportError) return BY_TRANSPORT[e.kind] ?? `The service page did not load as expected (${e.message}). Try again.`;
  const code = errorCode(e);
  if (BY_CODE[code]) return BY_CODE[code];
  if (e instanceof ApiError) {
    if (e.status === 429) return BY_CODE.RATE_LIMITED!;
    if (e.status >= 500) return 'The server had a problem. Try again in a few minutes.';
    return `The server refused this request (${code || e.status}).`;
  }
  if (OFFLINE.test(code)) return 'Cannot reach the server. Check your connection.';
  if (e instanceof Error && e.name === 'ZodError') return 'The server sent an answer this version does not understand. Update ScroSync.';
  return code;
}
