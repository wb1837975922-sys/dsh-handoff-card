/**
 * dsh-handoff-card — durable, evidence-aware task handoff between agent turns
 * and fresh sessions. Registers two host-only tools on the DSH tool service:
 * handoff_read and handoff_write. No model calls, network, or telemetry.
 *
 * @module dsh-handoff-card
 */

import { handoffPaths, readHandoff, writeHandoff } from './lib/store.js';
import { validateReadInput } from './lib/validation.js';

export const name = 'handoff-card';
export const inject = ['tools', 'workingDirectory'];

export const TEXT_OUTPUT = Object.freeze({
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['text'],
    properties: { text: { type: 'string', description: 'Tool result for the model.' } },
  },
  render(_args, value) {
    return [{ type: 'text', text: value.text }];
  },
});

const STRING_ARRAY = (description, itemDescription = 'One item.') => ({
  type: 'array',
  description,
  items: { type: 'string', description: itemDescription },
});

const EVIDENCE = {
  type: 'array',
  description: 'Concrete basis: source ids from sources, or a short direct observation. Required (non-empty) for a verified claim. No invented references.',
  items: { type: 'string', description: 'One source id or direct observation.' },
};

export const WRITE_PARAMETERS = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['expectedRevision', 'goal', 'state', 'decisions', 'claims', 'unresolved', 'nextActions', 'avoid', 'sources'],
  properties: {
    expectedRevision: {
      type: 'integer',
      description: 'Optimistic-concurrency token. Use 0 to create the first card; after a successful write use the returned revision; otherwise call handoff_read first. A stale value is refused without changes.',
    },
    goal: { type: 'string', description: 'The task objective, including the acceptance criterion if known (max 2000 chars).' },
    doneWhen: { type: 'string', description: 'Optional definition of done or acceptance test (max 2000 chars).' },
    state: { type: 'string', description: 'What is true NOW, plus the last verification you performed. Keep it a crisp snapshot, not a story. Include the observed state and result, not a dump of the whole trace (max 8000 chars).' },
    asOf: { type: 'string', description: 'Optional clock or event at which state was true, e.g. "2026-03-18 14:36 UTC+8". Use an explicit zone for time-sensitive work (max 200 chars).' },
    phase: { type: 'string', description: 'Optional short workflow phase or checkpoint, e.g. investigating, waiting, blocked, final review (max 120 chars).' },
    decisions: {
      type: 'array',
      description: 'Durable decisions and their reasons. These replace the prior list, so keep earlier decisions that still govern the work. Use [] for none.',
      items: {
        type: 'object', additionalProperties: false, required: ['decision', 'reason'],
        properties: {
          decision: { type: 'string', description: 'What was decided (max 700 chars).' },
          reason: { type: 'string', description: 'Why this option was chosen and what it rules out (max 2000 chars).' },
          evidence: EVIDENCE,
        },
      },
    },
    claims: {
      type: 'array',
      description: 'What is known and how strongly. These replace the prior list. status verified = directly observed in evidence (evidence is required); inferred = conclusion from cited basis; unverified = hypothesis needing a test. Never promote a hypothesis to verified without a direct check. Use [] for none.',
      items: {
        type: 'object', additionalProperties: false, required: ['statement', 'status'],
        properties: {
          statement: { type: 'string', description: 'The claim or conclusion, stated specifically (max 1500 chars).' },
          status: { type: 'string', enum: ['verified', 'inferred', 'unverified'], description: 'Epistemic status: verified, inferred, or unverified.' },
          evidence: EVIDENCE,
        },
      },
    },
    unresolved: {
      type: 'array',
      description: 'Open questions and the concrete check that would settle each. These replace the prior list. Use [] for none.',
      items: {
        type: 'object', additionalProperties: false, required: ['question', 'nextCheck'],
        properties: {
          question: { type: 'string', description: 'The unresolved question or doubt (max 1000 chars).' },
          nextCheck: { type: 'string', description: 'The test, query, source or human confirmation that can settle it (max 1000 chars).' },
        },
      },
    },
    nextActions: STRING_ARRAY('Ordered concrete next steps (max 30). Replaces the prior list; [] for none.'),
    avoid: STRING_ARRAY('Attempts already ruled out, dead ends, and tempting actions that duplicate work or violate a constraint. Replaces the prior list; [] for none.'),
    sources: {
      type: 'array',
      description: 'Where to fetch the original evidence on demand. Create a source for every durable fact the card relies on; keep only pointers, not copied source dumps. Replaces the prior list; [] for none.',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'locator'],
        properties: {
          id: { type: 'string', description: 'Short stable id starting with an ASCII letter, e.g. E-13; letters/digits/._:- only, unique within the card.' },
          locator: { type: 'string', description: 'One-line way to retrieve the original: absolute path, file+line, URL, message id, command, ticket id, etc.' },
          note: { type: 'string', description: 'Optional short reminder of what the source proves (max 400 chars).' },
        },
      },
    },
    constraintsToAdd: {
      type: 'array',
      description: 'New user hard constraints, if any, copied EXACTLY as the user stated them (do not tidy or paraphrase). Existing active constraints are inherited automatically; do not repeat them. Use omit or [] when there are none new. Current active texts can be re-read from handoff_read.',
      items: { type: 'string', description: 'One new constraint, verbatim in the user\'s original language/wording.' },
    },
    revokeConstraints: {
      type: 'array',
      description: 'Explicitly retire active hard constraints by id, only when the user has changed their instruction. Requires a reason. Omit or use [] for no revocations; silent removal is refused because constraints are append-only across writes.',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'reason'],
        properties: {
          id: { type: 'string', description: 'Active constraint id from handoff_read, e.g. C2.' },
          reason: { type: 'string', description: 'Why this constraint is no longer active, including the user instruction or evidence that changed it.' },
        },
      },
    },
  },
});

export const READ_PARAMETERS = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    revision: { type: 'integer', description: 'Optional 1-based revision to inspect. Omit to read the current card; old revisions are historical only and annotated with the current revision.' },
  },
});

const READ_DESCRIPTION = [
  'Read this workspace\'s task handoff card: objective, verbatim hard constraints, current state, decisions and reasons, verified/inferred/unverified claims, unresolved questions, next actions, dead ends and source locators.',
  'Call this first when resuming work from a prior session, after compaction, or whenever you need the authoritative saved snapshot for the current working directory.',
  'It returns a snapshot, not live truth: re-check time-sensitive facts and fetch the original source before consequential action. Cards are workspace-local and are not an automatic prompt injection.',
  'Reads the current revision by default. Pass revision to inspect an older immutable snapshot for audit. No network and no writes.',
].join(' ');

const WRITE_DESCRIPTION = [
  'Create or replace this workspace\'s task handoff card for a fresh agent with no shared conversation. Use it at meaningful checkpoints, before context runs out, or before handing work to another session.',
  'Write a SELF-CONTAINED snapshot: goal, NOW state with last verification, decisions and WHY, claims with correct epistemic status and evidence, open questions with their next check, ordered next actions, dead ends to avoid, and source locators to fetch original evidence on demand.',
  'Hard constraints are special: existing active constraints are inherited automatically and verbatim; use constraintsToAdd only for new user constraints quoted exactly, and revokeConstraints (id + reason) only when the user changed the requirement. Silent removal is refused.',
  'A verified claim must cite evidence; use inferred for conclusions with a cited basis and unverified for hypotheses. All reasoning sections are required and are replaced as a full snapshot, so carry forward what still holds and drop what is obsolete. Read with handoff_read first on every update and pass its revision as expectedRevision; expectedRevision 0 creates the first card. A stale expectedRevision is refused without changes.',
  'After a successful write, follow the returned current revision. Files live under .dsh/handoff/ in this session\'s workspace; no other workspace is touched.',
].join(' ');

function cwdResolver(ctx) {
  return async function currentWorkspace(exec) {
    if (!exec || !exec.agent) throw new Error('handoff: this tool requires an active agent session with a workspace.');
    const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
    if (!cwd) throw new Error('handoff: this session has no current workspace. Open a workspace folder, then retry.');
    return cwd;
  };
}

/** Build the tools without registering them (used by apply and by tests). */
export function createTools(ctx) {
  const currentWorkspace = cwdResolver(ctx);

  const handoffRead = {
    name: 'handoff_read',
    description: READ_DESCRIPTION,
    parameters: READ_PARAMETERS,
    output: TEXT_OUTPUT,
    isConcurrencySafe() { return true; },
    async execute(args, exec) {
      const options = validateReadInput(args ?? {});
      const cwd = await currentWorkspace(exec);
      const result = await readHandoff(cwd, options);
      if (result.state === null && result.revision === null) {
        return { text: result.text + ' Expected state path: ' + handoffPaths(cwd).state };
      }
      return { text: result.text };
    },
  };

  const handoffWrite = {
    name: 'handoff_write',
    description: WRITE_DESCRIPTION,
    parameters: WRITE_PARAMETERS,
    output: TEXT_OUTPUT,
    isConcurrencySafe() { return false; },
    async execute(args, exec) {
      const cwd = await currentWorkspace(exec);
      const sessionId = exec.agent.session && exec.agent.session.id ? String(exec.agent.session.id) : null;
      const result = await writeHandoff(cwd, args, { writerSessionId: sessionId, signal: exec.signal });
      return { text: result.text };
    },
  };

  return [handoffRead, handoffWrite];
}

/** Cordis entry point. Registration is owned by the tools service scope. */
export function apply(ctx) {
  for (const tool of createTools(ctx)) ctx.tools.register(tool);
}
