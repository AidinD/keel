/**
 * Days, in local time.
 *
 * "Due today" is about the day you are standing in, not UTC.
 * `toISOString().slice(0, 10)` is the obvious way to get it and is wrong for
 * anyone east of Greenwich for part of every night: at 01:00 in Stockholm it
 * hands back yesterday.
 */
/** @param {number} at @returns {string} `YYYY-MM-DD` */
export declare function localDate(at: number): string;
/**
 * Whole days from `today` to `due`. Negative when it has passed.
 *
 * @param {string} due @param {string} today both `YYYY-MM-DD`
 */
export declare const daysUntil: (due: string, today: string) => number;
