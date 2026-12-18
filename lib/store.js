/**
 * Filesystem store for dsh-handoff-card.
 * Workspace layout:
 *   .dsh/handoff/card.json                 authoritative state (current revision)
 *   .dsh/handoff/CARD.md                   rendered projection of the current state
 *   .dsh/handoff/history/revision-0001.md  immutable rendered history
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CARD_FORMAT, buildNextState, assertRenderable, renderMarkdown,
} from './card.js';
import { HandoffInputError, isPlainObject, validateWriteInput } from './validation.js';

const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 5_000;

export function handoffPaths(cwd) {
  const root = path.resolve(cwd, '.dsh', 'handoff');
  return {
    root,
    state: path.join(root, 'card.json'),
    markdown: path.join(root, 'CARD.md'),
    history: path.join(root, 'history'),
    lock: path.join(root, '.write.lock'),
    revision: (revision) => path.join(root, 'history', 'revision-' + String(revision).padStart(4, '0') + '.md'),
  };
}

function corruption(file, detail) {
  return new Error('Cannot read ' + file + ': ' + detail + ' The card may have been manually edited. Restore a valid handoff-card/v1 state or remove the file before creating a fresh card.');
}

function assertLoadedState(state, file) {
  if (!isPlainObject(state) || state.format !== CARD_FORMAT || !Number.isSafeInteger(state.revision) || state.revision < 1) {
    throw corruption(file, 'it is not a valid handoff-card/v1 state.');
  }
  const arrays = ['constraints', 'revokedConstraints', 'decisions', 'claims', 'unresolved', 'nextActions', 'avoid', 'sources'];
  if (arrays.some((key) => !Array.isArray(state[key])) || typeof state.goal !== 'string' || typeof state.state !== 'string') {
    throw corruption(file, 'one or more required fields are missing or have the wrong type.');
  }
  return state;
}

/** Return the authoritative current state, or null when no card exists. */
export async function readState(cwd) {
  const paths = handoffPaths(cwd);
  let raw;
  try {
    raw = await fs.readFile(paths.state, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  let state;
  try {
    state = JSON.parse(raw);
  } catch (error) {
    throw corruption(paths.state, 'it is not valid JSON (' + error.message + ').');
  }
  return assertLoadedState(state, paths.state);
}

const NO_CARD_GUIDANCE = [
  'No handoff card exists for the current workspace.',
  'Create a reusable snapshot with handoff_write and expectedRevision: 0.',
  'Cards are workspace-local files under .dsh/handoff/; no other workspace or session is searched.',
].join(' ');

/**
 * Read the current card, or one immutable historical revision.
 * @returns {Promise<{text: string, revision: number | null, currentRevision: number | null, state: object | null}>}
 */
export async function readHandoff(cwd, options = {}) {
  const paths = handoffPaths(cwd);
  const current = await readState(cwd);
  const currentRevision = current ? current.revision : null;

  if (options.revision === undefined) {
    if (!current) return { text: NO_CARD_GUIDANCE, revision: null, currentRevision: null, state: null };
    return { text: renderMarkdown(current), revision: current.revision, currentRevision, state: current };
  }

  if (current && options.revision === current.revision) {
    return { text: renderMarkdown(current), revision: current.revision, currentRevision, state: current };
  }
  if (current && options.revision > current.revision) {
    throw new HandoffInputError('handoff_read: revision ' + options.revision + ' does not exist; current revision is ' + current.revision + '.');
  }
  let historical;
  try {
    historical = await fs.readFile(paths.revision(options.revision), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new HandoffInputError('handoff_read: revision ' + options.revision + ' does not exist'
        + (current ? '; current revision is ' + current.revision + '.' : '.'));
    }
    throw error;
  }
  const notice = 'Historical snapshot — revision ' + options.revision + (current ? ' (current revision is ' + current.revision + ')' : '')
    + '. This is NOT the current card. Read with revision omitted for the latest state.\n\n';
  return { text: notice + historical, revision: options.revision, currentRevision, state: null };
}

async function acquireLock(paths, signal) {
  await fs.mkdir(paths.root, { recursive: true });
  const started = Date.now();
  for (;;) {
    const token = process.pid + ':' + Date.now() + ':' + randomUUID();
    try {
      const handle = await fs.open(paths.lock, 'wx');
      try {
        await handle.writeFile(token, 'utf8');
      } finally {
        await handle.close();
      }
      return async () => {
        try {
          const current = await fs.readFile(paths.lock, 'utf8');
          if (current === token) await fs.unlink(paths.lock);
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        const info = await fs.stat(paths.lock);
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await fs.unlink(paths.lock).catch((unlinkError) => { if (unlinkError?.code !== 'ENOENT') throw unlinkError; });
          continue;
        }
      } catch (statError) {
        if (statError?.code !== 'ENOENT') throw statError;
        continue;
      }
      if (Date.now() - started > LOCK_WAIT_MS) {
        throw new HandoffInputError('handoff_write is busy: another write in this workspace is still running. No change was made. Wait for it to finish, then call handoff_read before retrying.');
      }
      await delay(25, undefined, { signal });
    }
  }
}

async function atomicWrite(target, content) {
  const temp = target + '.tmp-' + process.pid + '-' + randomUUID();
  try {
    await fs.writeFile(temp, content, { encoding: 'utf8', flag: 'wx' });
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

function staleMessage(expected, current) {
  if (current === 0 && expected > 0) {
    return 'handoff_write refused: expected revision ' + expected + ' but no card exists. Use expectedRevision: 0 to create the first card.';
  }
  if (current > 0 && expected === 0) {
    return 'handoff_write refused: a card already exists at revision ' + current + '. Call handoff_read and merge your update into the latest card; use expectedRevision: ' + current + '.';
  }
  return 'handoff_write refused: stale revision (expected ' + expected + ', current ' + current + '). Nothing was changed. Call handoff_read, reconcile the new information with the latest card, then write again with expectedRevision: ' + current + '.';
}

/**
 * Validate and atomically create the next revision. A stale expectedRevision
 * is refused before constraint policy, writes, or history changes.
 */
export async function writeHandoff(cwd, rawInput, context = {}) {
  const input = validateWriteInput(rawInput);
  const paths = handoffPaths(cwd);
  const writerSessionId = context.writerSessionId ?? null;
  const signal = context.signal;
  const release = await acquireLock(paths, signal);
  try {
    const previous = await readState(cwd);
    const current = previous ? previous.revision : 0;
    if (input.expectedRevision !== current) throw new HandoffInputError(staleMessage(input.expectedRevision, current));

    const now = context.now ? new Date(context.now) : new Date();
    if (Number.isNaN(now.getTime())) throw new HandoffInputError('handoff_write: context.now is not a valid date.');
    const next = buildNextState(previous, input, writerSessionId, now);
    const markdown = assertRenderable(next);

    const oldIds = new Set(previous ? previous.constraints.map((c) => c.id) : []);
    const addedIds = next.constraints.filter((c) => !oldIds.has(c.id)).map((c) => c.id);

    await fs.mkdir(paths.history, { recursive: true });
    await atomicWrite(paths.revision(next.revision), markdown);
    await atomicWrite(paths.state, JSON.stringify(next, null, 2) + '\n');
    await atomicWrite(paths.markdown, markdown);

    const receipt = [
      'Handoff card saved — revision ' + next.revision + '.',
      'Previous revision: ' + (previous ? previous.revision : 'none') + '. Next write must use expectedRevision: ' + next.revision + '.',
      'Active hard constraints: ' + (next.constraints.length ? next.constraints.map((c) => c.id).join(', ') : 'none')
        + (addedIds.length ? ' · added: ' + addedIds.join(', ') : '')
        + (input.revokeConstraints.length ? ' · revoked: ' + input.revokeConstraints.map((r) => r.id).join(', ') : '') + '.',
      'Claims: ' + next.claims.length + ' · unresolved: ' + next.unresolved.length + ' · sources: ' + next.sources.length + '.',
      'Card: ' + paths.markdown,
      'Authoritative state: ' + paths.state,
      'History snapshot: ' + paths.revision(next.revision),
    ].join('\n');
    return { text: receipt, revision: next.revision, state: next, markdown };
  } finally {
    await release();
  }
}
