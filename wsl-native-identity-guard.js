// Compatibility for children forked by already-running, retained old revisions.
// This does not register an old preset or change tools; it only normalizes new
// session metadata through the same append-only event used by the migration.
export const inject = ['sessions'];

/** Every historical spelling of this preset's identity, newest first. */
const LEGACY_IDS = new Set(['Standard-wsl', 'wsl-standard']);
const TARGET_ID = 'standard-wsl';

export function normalizeLegacyIdentity(session) {
  let id = session.header.agentPreset;
  for (const event of session.snapshotEvents()) {
    if (event.type === 'agent-preset/selected') id = event.data.agentPreset;
  }
  if (!LEGACY_IDS.has(id)) return false;
  session.append('agent-preset/selected', { agentPreset: TARGET_ID });
  return true;
}

export function apply(ctx) {
  ctx.on('session/created', (session) => {
    if (normalizeLegacyIdentity(session)) {
      ctx.sessions.flush(session).catch(error => ctx.logger.warn('WSL preset identity checkpoint: ' + String(error)));
    }
  });
}
