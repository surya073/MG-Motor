'use strict';

/**
 * customerNameEcho.js
 * -----------------------------------------------------------------------
 * Name round-trip guard, shared by every dealer CRM (MG weekly meeting,
 * 15 Dec 2026). A dealer CRM that keeps its own last name and posts back
 * first + last can return MG's full name with its surname added again
 * ("Lyall Stevens STEVENS"). Taken as a dealer edit, that grew the name on
 * every round trip. No I/O.
 */

const squash = (value) => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Whether `incoming` is MG's name with only words MG's name already has added
 * after it ("Lyall Stevens STEVENS" for "Lyall Stevens"; "Kumar Aklesh Kumar
 * Aklesh" for "Kumar Aklesh"). That is an echo, not an edit. A new or changed
 * word is a real edit and returns false.
 */
function isRepeatedNameEcho(incoming, mgName) {
  const mg = squash(mgName);
  const got = squash(incoming);
  if (!mg || !got.startsWith(`${mg} `)) return false;
  const known = new Set(mg.split(' '));
  return got.slice(mg.length + 1).split(' ').every((word) => known.has(word));
}

module.exports = { isRepeatedNameEcho, squash };
