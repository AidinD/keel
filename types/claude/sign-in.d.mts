/**
 * Signing Claude Code in again, from an app, without touching the credentials.
 *
 * `ask` reports a signed-out machine with `signedOut: true`; this is the other
 * half - what a "Sign in" button next to that message does.
 *
 * ## Why a visible terminal and not a hidden process
 *
 * `claude auth login` (2.1.x, measured 2026-12-21) opens the browser to the
 * OAuth page and waits for it to call back - and at the same time prints
 * "Paste code here if prompted >" and reads stdin, because when the browser
 * shows a code instead of redirecting, typing that code is the only way to
 * finish. A hidden process has nowhere to type into, so a sign-in that took
 * that branch would hang until it was killed. The window is Claude Code's own;
 * the app never sees what goes through it.
 *
 * ## Why the end is read from `claude auth status`, not from the exit
 *
 * After "Login successful" the CLI waits for Enter, so the window can stay
 * open for as long as nobody presses it - with the machine already signed in.
 * Polling the status (exit 0 when signed in, 1 when not, per the CLI
 * reference) notices the moment it is done; the window closing only answers
 * the other question, whether it was given up on.
 */
import { spawn } from 'node:child_process';
/** How long a sign-in may stay open before it is treated as abandoned. */
export declare const SIGN_IN_TIMEOUT_MS: number;
export type SignInResult = {
    ok: true;
} | {
    ok: false;
    reason: string;
};
export type SignInOptions = {
    /**
     * The terminal window's title.
     */
    title?: string;
    timeoutMs?: number;
    pollMs?: number;
    /**
     * Test seam.
     */
    spawnImpl?: typeof spawn;
};
/**
 * @typedef {{ ok: true } | { ok: false, reason: string }} SignInResult
 */
/**
 * @typedef {object} SignInOptions
 * @property {string} [title] The terminal window's title.
 * @property {number} [timeoutMs]
 * @property {number} [pollMs]
 * @property {typeof spawn} [spawnImpl] Test seam.
 */
/**
 * Whether Claude Code is signed in on this machine.
 *
 * Never rejects: a status that cannot be read is "not signed in", which is the
 * answer that keeps the sign-in offered rather than hiding it.
 *
 * @param {object} [options]
 * @param {typeof spawn} [options.spawnImpl] Test seam.
 * @returns {Promise<boolean>}
 */
export declare function signedIn({ spawnImpl }?: {
    spawnImpl?: typeof spawn;
}): Promise<boolean>;
/**
 * Open `claude auth login` in a terminal window and resolve when it is done.
 *
 * Resolves `{ ok: true }` as soon as the status says signed in, whether or not
 * the window has been closed yet; `{ ok: false, reason }` when the window is
 * closed first, when it could not be opened, or after `timeoutMs`. Never
 * rejects. One call is one window: a caller that may be asked twice should
 * hold on to the promise rather than call again.
 *
 * Windows only, because that is where the suite runs; elsewhere it says so.
 *
 * @param {SignInOptions} [options]
 * @returns {Promise<SignInResult>}
 */
export declare function signIn({ title, timeoutMs, pollMs, spawnImpl }?: SignInOptions): Promise<SignInResult>;
