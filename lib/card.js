/**
 * Handoff card domain logic. No filesystem, clock, or DSH imports live here:
 * given a prior card and a validated write, make the next snapshot and render it.
 */

import { HandoffInputError, LIMITS } from './validation.js';

export const CARD_FORMAT = 'handoff-card/v1';

const fail = (message) => {
  throw new HandoffInputError('handoff_write: ' + message);
};

function assertPriorShape(previous) {
  if (previous === undefined || previous === null) return;
  if (!previous || !Number.isInteger(previous.revision) || previous.revision < 1
      || !Array.isArray(previous.constraints) || !Array.isArray(previous.revokedConstraints)) {
    fail('the existing .dsh/handoff/card.json is not a valid handoff-card/v1 state. Fix or restore it before writing.');
  }
}

function constraintNumber(id, list) {
  const match = /^C([1-9][0-9]*)$/.exec(id);
  if (!match) fail('the existing card has a malformed constraint id (' + String(id) + ') in ' + list + '.');
  return Number(match[1]);
}

/**
 * Constraints are the one append-only part of a handoff. Existing active text
 * is carried byte-for-byte by the store; only an explicit revocation removes it.
 */
export function applyConstraintPolicy(previous, additions, revocations, nextRevision) {
  assertPriorShape(previous);
  const active = previous ? previous.constraints.map((c) => ({ id: c.id, text: c.text })) : [];
  const revoked = previous ? previous.revokedConstraints.map((c) => ({ ...c })) : [];

  const revokedNow = new Map();
  for (const request of revocations) {
    if (revokedNow.has(request.id)) fail('revokeConstraints lists ' + request.id + ' more than once.');
    if (!active.some((c) => c.id === request.id)) {
      fail(request.id + ' is not an active constraint in revision ' + (previous ? previous.revision : 0) + '. Call handoff_read for the current ids; only active constraints can be revoked.');
    }
    revokedNow.set(request.id, request.reason);
  }

  const unchanging = active.filter((c) => !revokedNow.has(c.id));
  const activeTexts = new Set(unchanging.map((c) => c.text));
  const revokedTexts = new Set(revoked.map((c) => c.text));
  const seenAdditions = new Set();
  for (const text of additions) {
    if (seenAdditions.has(text)) fail('constraintsToAdd repeats the same text. Send each new constraint once.');
    seenAdditions.add(text);
    const existing = unchanging.find((c) => c.text === text);
    if (existing) fail('This constraint is already active as ' + existing.id + '; there is no need to add it again. Constraints are inherited automatically.');
    const old = revoked.find((c) => c.text === text);
    if (old) fail('This text was already revoked (' + old.id + ' at revision ' + old.revokedAtRevision + '). If the user has explicitly reissued it, record their new wording as a distinct constraint.');
    if (revokedTexts.has(text)) fail('This text was already revoked. If the user has explicitly reissued it, record their new wording as a distinct constraint.');
  }

  let highest = 0;
  for (const c of [...active, ...revoked]) highest = Math.max(highest, constraintNumber(c.id, 'constraints/revokedConstraints'));
  if (highest >= 1000000) fail('constraint id space is exhausted.');
  let number = highest;
  const nextActive = [...unchanging];
  for (const text of additions) nextActive.push({ id: 'C' + (++number), text });

  const newlyRevoked = [];
  for (const old of active) {
    if (!revokedNow.has(old.id)) continue;
    newlyRevoked.push({ id: old.id, text: old.text, reason: revokedNow.get(old.id), revokedAtRevision: nextRevision });
  }
  const nextRevoked = [...revoked, ...newlyRevoked];

  if (nextActive.length + nextRevoked.length > LIMITS.maxStoredConstraints) {
    fail('this card would exceed the limit of ' + LIMITS.maxStoredConstraints + ' stored constraints (active + revoked). Start a new card after archiving this one, or keep additions to the current task only.');
  }
  return { constraints: nextActive, revokedConstraints: nextRevoked };
}

/** Build the complete next version. expectedRevision was already compared by the store. */
export function buildNextState(previous, input, writerSessionId, now = new Date()) {
  assertPriorShape(previous);
  const nextRevision = previous ? previous.revision + 1 : 1;
  const { constraints, revokedConstraints } = applyConstraintPolicy(
    previous, input.constraintsToAdd, input.revokeConstraints, nextRevision,
  );
  return {
    format: CARD_FORMAT,
    revision: nextRevision,
    updatedAt: now.toISOString(),
    writerSessionId: writerSessionId ?? null,
    asOf: input.asOf,
    phase: input.phase,
    goal: input.goal,
    doneWhen: input.doneWhen,
    state: input.state,
    constraints,
    revokedConstraints,
    decisions: input.decisions,
    claims: input.claims,
    unresolved: input.unresolved,
    nextActions: input.nextActions,
    avoid: input.avoid,
    sources: input.sources,
  };
}

function oneLine(value) {
  return value.replace(/\s+/g, ' ').trim();
}

function lines(text, indent = '') {
  return text.replace(/\r\n?/g, '\n').replace(/\n/g, '\n' + indent);
}

function fence(text) {
  const runs = text.match(/`+/g) || [];
  const ticks = '`'.repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
  return ticks + 'text\n' + text + '\n' + ticks;
}

function inlineCode(text) {
  const runs = text.match(/`+/g) || [];
  if (runs.length === 0) return '`' + text + '`';
  const ticks = '`'.repeat(Math.max(...runs.map((run) => run.length + 1)));
  return ticks + ' ' + text + ' ' + ticks;
}

function none() {
  return '_None recorded._';
}

/** Render the canonical model-facing Markdown. Derived only from the JSON state. */
export function renderMarkdown(state) {
  const out = [];
  out.push('# Task handoff — revision ' + state.revision);
  out.push('');
  out.push('> Snapshot, not a live clock. Re-check time-sensitive facts before acting.');
  out.push('> Saved: ' + oneLine(state.updatedAt)
    + (state.asOf ? ' · State as of: ' + oneLine(state.asOf) : ' · State as of: not specified')
    + (state.phase ? ' · Phase: ' + oneLine(state.phase) : ''));
  if (state.writerSessionId) out.push('> Writer session: ' + inlineCode(oneLine(state.writerSessionId)));
  out.push('');
  out.push('## Goal');
  out.push(state.goal);
  if (state.doneWhen) {
    out.push('');
    out.push('**Definition of done:** ' + lines(state.doneWhen));
  }
  out.push('');
  out.push('## Current state');
  out.push(state.state);
  out.push('');
  out.push('## Hard constraints — active (verbatim)');
  out.push('These texts are carried forward automatically. Do not weaken or paraphrase them. Revoke only with an explicit reason.');
  if (state.constraints.length === 0) {
    out.push('');
    out.push(none());
  }
  for (const c of state.constraints) {
    out.push('');
    out.push('### ' + c.id);
    out.push(fence(c.text));
  }
  if (state.revokedConstraints.length > 0) {
    out.push('');
    out.push('## Revoked constraints — history only');
    out.push('No longer active. Do not enforce them; do not silently reuse them.');
    for (const c of state.revokedConstraints) {
      out.push('');
      out.push('### ' + c.id + ' — revoked at revision ' + c.revokedAtRevision);
      out.push('Reason: ' + lines(c.reason));
      out.push(fence(c.text));
    }
  }
  out.push('');
  out.push('## Decisions');
  if (state.decisions.length === 0) out.push(none());
  for (const d of state.decisions) {
    out.push('- **Decision:** ' + lines(d.decision));
    out.push('  - **Why:** ' + lines(d.reason, '    '));
    if (d.evidence.length > 0) out.push('  - **Evidence:** ' + d.evidence.join('; '));
  }
  out.push('');
  out.push('## Claims');
  out.push('Only verified claims are directly supported; inferred claims are conclusions; unverified claims are hypotheses, not facts.');
  if (state.claims.length === 0) out.push(none());
  for (const c of state.claims) {
    out.push('- **[' + c.status + ']** ' + lines(c.statement));
    if (c.evidence.length > 0) out.push('  - ' + (c.status === 'inferred' ? 'Basis' : 'Evidence') + ': ' + c.evidence.join('; '));
    if (c.status === 'unverified') out.push('  - Not fact yet: find a test in Unresolved or Next actions.');
  }
  out.push('');
  out.push('## Unresolved');
  if (state.unresolved.length === 0) out.push(none());
  for (const u of state.unresolved) {
    out.push('- **Question:** ' + lines(u.question));
    out.push('  - **Next check:** ' + lines(u.nextCheck, '    '));
  }
  out.push('');
  out.push('## Next actions');
  if (state.nextActions.length === 0) out.push(none());
  state.nextActions.forEach((action, i) => out.push((i + 1) + '. ' + lines(action, '   ')));
  out.push('');
  out.push('## Do not repeat or redo');
  if (state.avoid.length === 0) out.push(none());
  for (const item of state.avoid) out.push('- ' + lines(item));
  out.push('');
  out.push('## Sources — fetch the original on demand');
  if (state.sources.length === 0) out.push(none());
  for (const s of state.sources) {
    out.push('- [' + s.id + '] ' + inlineCode(s.locator) + (s.note ? ' — ' + lines(s.note) : ''));
  }
  out.push('');
  return out.join('\n');
}

export function assertRenderable(state) {
  const markdown = renderMarkdown(state);
  if (markdown.length > LIMITS.rendered) {
    fail('the rendered card would be ' + markdown.length + ' characters (limit ' + LIMITS.rendered + '). Compress prose, split off detail behind source locators, or start a fresh card for a new task.');
  }
  return markdown;
}
