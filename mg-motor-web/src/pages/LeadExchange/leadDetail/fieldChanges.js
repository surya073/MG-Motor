/**
 * fieldChanges.js
 * -----------------------------------------------------------------------
 * Parses the field changes recorded on an integration log entry. The lowest
 * layer of the lead detail helpers: timelineFormat.js and dealerActivity.js
 * both build on it.
 */

function parseFieldChanges(entry) {
  if (!entry.field_changes) return [];
  try {
    const parsed = JSON.parse(entry.field_changes);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export { parseFieldChanges };
