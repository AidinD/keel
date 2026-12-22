/**
 * What on the task board counts as a commitment that is coming due.
 *
 * Two apps ask this about the same board: Brief once each morning, for a section
 * on a page, and Pip all day, for the one thing it offers. The rule lives here so
 * that it is one rule. If each app kept its own, a card could be "due soon" on
 * one surface and not on the other, and changing the limit would mean remembering
 * both.
 *
 * Local file, read-only, no model and no network: a board carries codenames and
 * private projects.
 *
 * What is NOT here is how the result is shown - capping, ordering against other
 * sources, the words for how far off it is. Those belong to each surface.
 */
export { daysUntil, localDate } from './days.mjs';
/** How far ahead a deadline reaches. */
export declare const DUE_WITHIN_DAYS = 3;
/**
 * How late a card may be and still count as "soon".
 *
 * A card 7 days late is in; 8 is out. "More than a week" is the reader's own
 * rule, so the boundary is on the side of showing it: the eighth day is the first
 * one it vanishes. Past that it is no longer soon, it is a decision somebody keeps
 * not making, and Jot still holds it.
 */
export declare const JOT_LATE_DAYS = 7;
export type JotCommitment = {
    /**
     * Stable, so a card that stays due is the same one twice.
     */
    id: string;
    text: string;
    /**
     * `YYYY-MM-DD`, local.
     */
    due: string;
    source: 'jot';
    /**
     * The card's category.
     */
    anchor?: string;
    status: string;
};
export type JotCandidates = {
    state: 'ok';
    items: JotCommitment[];
} | {
    state: 'unavailable';
    reason: string;
};
/**
 * @typedef {object} JotCommitment
 * @property {string} id Stable, so a card that stays due is the same one twice.
 * @property {string} text
 * @property {string} due `YYYY-MM-DD`, local.
 * @property {'jot'} source
 * @property {string} [anchor] The card's category.
 * @property {string} status
 */
/** @typedef {{ state: 'ok', items: JotCommitment[] } | { state: 'unavailable', reason: string }} JotCandidates */
/**
 * Pick the cards that are up to a week overdue or due within the window.
 *
 * `review` counts as open. A card in review is finished work waiting for its
 * owner to check it, which is a promise still standing; only `done` ends one.
 *
 * @param {unknown} board The parsed `todos.json`.
 * @param {number} now
 * @param {number} [withinDays]
 * @returns {JotCandidates}
 */
export declare function candidatesFromJot(board: unknown, now: number, withinDays?: number): JotCandidates;
/**
 * The same, from the board's file.
 *
 * A board that is missing or half-written is a stated reason, never an empty
 * list: "nothing is due" and "could not look" are different answers.
 *
 * @param {string} jotDir
 * @param {number} now
 * @param {object} options
 * @param {string} options.app Who is asking, for the sentence a person reads.
 * @returns {JotCandidates}
 */
export declare function readJotCandidates(jotDir: string, now: number, { app }: {
    app: string;
}): JotCandidates;
