/**
 * Days, in local time.
 *
 * "Due today" is about the day you are standing in, not UTC.
 * `toISOString().slice(0, 10)` is the obvious way to get it and is wrong for
 * anyone east of Greenwich for part of every night: at 01:00 in Stockholm it
 * hands back yesterday.
 */

/** @param {number} at @returns {string} `YYYY-MM-DD` */
export function localDate(at) {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** @param {string} date `YYYY-MM-DD` */
function dayNumber(date) {
  const [year, month, day] = date.split('-').map(Number)
  // UTC on purpose: a day count that crosses a daylight-saving change must not
  // come out as 23 or 25 hours rounded the wrong way.
  return Math.round(Date.UTC(year, month - 1, day) / 86400000)
}

/**
 * Whole days from `today` to `due`. Negative when it has passed.
 *
 * @param {string} due @param {string} today both `YYYY-MM-DD`
 */
export const daysUntil = (due, today) => dayNumber(due) - dayNumber(today)
