/**
 * Pure input validation for handoff_write. The model-facing schema is the
 * narrow DSH JSON Schema subset, so these bounds are enforced here instead.
 */

export class HandoffInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'HandoffInputError';
  }
}

const fail = (message) => {
  throw new HandoffInputError('handoff_write: ' + message);
};

export const LIMITS = Object.freeze({
  goal: 2000,
  doneWhen: 2000,
  state: 8000,
  asOf: 200,
  phase: 120,
  constraint: 1200,
  constraintsToAdd: 30,
  revokeConstraints: 30,
  maxStoredConstraints: 120,
  decisions: 30,
  decision: 700,
  reason: 2000,
  evidence: 12,
  evidenceItem: 500,
  claims: 50,
  claim: 1500,
  unresolved: 30,
  question: 1000,
  nextActions: 30,
  action: 1000,
  avoid: 30,
  sources: 50,
  sourceId: 64,
  locator: 1000,
  note: 400,
  revokeReason: 1000,
  rendered: 48000,
});

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function expectObject(value, label) {
  if (!isPlainObject(value)) fail(label + ' must be a JSON object.');
  return value;
}

export function expectKeys(object, allowed, label) {
  const extras = Object.keys(object).filter((key) => !allowed.includes(key));
  if (extras.length > 0) {
    fail(label + ' has unknown field(s): ' + extras.join(', ') + '. Allowed: ' + allowed.join(', ') + '.');
  }
}

export function expectArray(value, label, maxItems) {
  if (!Array.isArray(value)) fail(label + ' must be an array.');
  if (value.length > maxItems) fail(label + ' has ' + value.length + ' items; maximum is ' + maxItems + '.');
  return value;
}

export function text(value, label, maxLength, options = {}) {
  if (typeof value !== 'string') fail(label + ' must be a string.');
  if (value.trim().length === 0) fail(label + ' must not be blank.');
  if (!options.preserveWhitespace) value = value.trim();
  if (value.length > maxLength) {
    fail(label + ' is ' + value.length + ' characters; maximum is ' + maxLength + '. Shorten it or move source detail behind a authority/source locator.');
  }
  return value;
}

export function optionalText(value, label, maxLength) {
  if (value === undefined) return null;
  return text(value, label, maxLength);
}

export function textArray(value, label, maxItems, maxItemLength) {
  expectArray(value, label, maxItems);
  return value.map((item, index) => text(item, label + '[' + index + ']', maxItemLength));
}

export function validateRevision(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) fail(label + ' must be an integer >= 0.');
  return value;
}

export function validateEvidence(value, label) {
  if (value === undefined) return [];
  return textArray(value, label, LIMITS.evidence, LIMITS.evidenceItem);
}

/** Validate and normalize the deterministic parts of handoff_write. */
export function validateWriteInput(raw) {
  const input = expectObject(raw, 'handoff_write input');
  expectKeys(input, [
    'expectedRevision', 'goal', 'doneWhen', 'state', 'asOf', 'phase',
    'decisions', 'claims', 'unresolved', 'nextActions', 'avoid', 'sources',
    'constraintsToAdd', 'revokeConstraints',
  ], 'handoff_write input');

  if (input.expectedRevision === undefined) fail('expectedRevision is required (0 to create, or the revision from handoff_read).');
  const expectedRevision = validateRevision(input.expectedRevision, 'expectedRevision');
  if (input.goal === undefined) fail('goal is required.');
  if (input.state === undefined) fail('state is required.');
  if (input.decisions === undefined || input.claims === undefined || input.unresolved === undefined
      || input.nextActions === undefined || input.avoid === undefined || input.sources === undefined) {
    fail('decisions, claims, unresolved, nextActions, avoid and sources are required on every write; pass [] when a section is empty. A write replaces the whole reasoning snapshot, while constraints are carried separately.');
  }

  const goal = text(input.goal, 'goal', LIMITS.goal);
  const doneWhen = optionalText(input.doneWhen, 'doneWhen', LIMITS.doneWhen);
  const state = text(input.state, 'state', LIMITS.state);
  const asOf = optionalText(input.asOf, 'asOf', LIMITS.asOf);
  const phase = optionalText(input.phase, 'phase', LIMITS.phase);

  const decisions = expectArray(input.decisions, 'decisions', LIMITS.decisions).map((item, index) => {
    const at = 'decisions[' + index + ']';
    const d = expectObject(item, at);
    expectKeys(d, ['decision', 'reason', 'evidence'], at);
    if (d.decision === undefined || d.reason === undefined) fail(at + ' requires decision and reason.');
    return {
      decision: text(d.decision, at + '.decision', LIMITS.decision),
      reason: text(d.reason, at + '.reason', LIMITS.reason),
      evidence: validateEvidence(d.evidence, at + '.evidence'),
    };
  });

  const claims = expectArray(input.claims, 'claims', LIMITS.claims).map((item, index) => {
    const at = 'claims[' + index + ']';
    const c = expectObject(item, at);
    expectKeys(c, ['statement', 'status', 'evidence'], at);
    if (c.statement === undefined || c.status === undefined) fail(at + ' requires statement and status.');
    if (!['verified', 'inferred', 'unverified'].includes(c.status)) {
      fail(at + '.status must be "verified" (direct observation with evidence), "inferred" (conclusion, cite its basis) or "unverified" (a hypothesis that still needs a test).');
    }
    const evidence = validateEvidence(c.evidence, at + '.evidence');
    if (c.status === 'verified' && evidence.length === 0) {
      fail(at + ' is marked verified but cites no evidence. Add at least one direct observation or source reference in evidence, or change status to inferred/unverified.');
    }
    return { statement: text(c.statement, at + '.statement', LIMITS.claim), status: c.status, evidence };
  });

  const unresolved = expectArray(input.unresolved, 'unresolved', LIMITS.unresolved).map((item, index) => {
    const at = 'unresolved[' + index + ']';
    const u = expectObject(item, at);
    expectKeys(u, ['question', 'nextCheck'], at);
    if (u.question === undefined || u.nextCheck === undefined) fail(at + ' requires question and nextCheck.');
    return {
      question: text(u.question, at + '.question', LIMITS.question),
      nextCheck: text(u.nextCheck, at + '.nextCheck', LIMITS.question),
    };
  });

  const nextActions = textArray(input.nextActions, 'nextActions', LIMITS.nextActions, LIMITS.action);
  const avoid = textArray(input.avoid, 'avoid', LIMITS.avoid, LIMITS.action);

  const seenSourceIds = new Set();
  const sources = expectArray(input.sources, 'sources', LIMITS.sources).map((item, index) => {
    const at = 'sources[' + index + ']';
    const s = expectObject(item, at);
    expectKeys(s, ['id', 'locator', 'note'], at);
    if (s.id === undefined || s.locator === undefined) fail(at + ' requires id and locator.');
    const id = text(s.id, at + '.id', LIMITS.sourceId);
    if (!/^[A-Za-z][A-Za-z0-9_.:-]*$/.test(id)) {
      fail(at + '.id must start with a letter and contain only ASCII letters, digits, underscore, dot, colon or hyphen. Use a stable label such as E-13 or EVIDENCE-7.');
    }
    if (seenSourceIds.has(id)) fail('Duplicate source id: ' + id + '.');
    seenSourceIds.add(id);
    const locator = text(s.locator, at + '.locator', LIMITS.locator);
    if (/[\r\n]/.test(locator)) fail(at + '.locator must be a single line (a path, URL, message id, file and line, or command).');
    const note = optionalText(s.note, at + '.note', LIMITS.note);
    return { id, locator, note };
  });

  const constraintsToAdd = input.constraintsToAdd === undefined
    ? []
    : textArray(input.constraintsToAdd, 'constraintsToAdd', LIMITS.constraintsToAdd, LIMITS.constraint);
  // Different from ordinary text: keep the user's wording and whitespace exactly.
  if (input.constraintsToAdd !== undefined) {
    expectArray(input.constraintsToAdd, 'constraintsToAdd', LIMITS.constraintsToAdd).forEach((item, index) => {
      if (typeof item !== 'string') fail('constraintsToAdd[' + index + '] must be a string.');
      if (item.trim().length === 0) fail('constraintsToAdd[' + index + '] must not be blank.');
      if (item.length > LIMITS.constraint) fail('constraintsToAdd[' + index + '] is too long (' + item.length + ' > ' + LIMITS.constraint + ' characters).');
    });
  }

  const revokeConstraints = input.revokeConstraints === undefined
    ? []
    : expectArray(input.revokeConstraints, 'revokeConstraints', LIMITS.revokeConstraints).map((item, index) => {
      const at = 'revokeConstraints[' + index + ']';
      const r = expectObject(item, at);
      expectKeys(r, ['id', 'reason'], at);
      if (r.id === undefined || r.reason === undefined) fail(at + ' requires id (e.g. C2) and reason.');
      if (typeof r.id !== 'string' || !/^C[1-9][0-9]*$/.test(r.id)) fail(at + '.id must be an active constraint id such as C2.');
      return { id: r.id, reason: text(r.reason, at + '.reason', LIMITS.revokeReason) };
    });

  return {
    expectedRevision, goal, doneWhen, state, asOf, phase,
    decisions, claims, unresolved, nextActions, avoid, sources,
    constraintsToAdd: input.constraintsToAdd === undefined ? [] : [...input.constraintsToAdd],
    revokeConstraints,
  };
}

/** Validate the read tool's arguments. */
export function validateReadInput(raw) {
  if (raw === undefined || raw === null) return {};
  const input = expectObject(raw, 'handoff_read input');
  expectKeys(input, ['revision'], 'handoff_read input');
  if (input.revision === undefined) return {};
  const revision = validateRevision(input.revision, 'revision');
  if (revision === 0) fail('revision must be >= 1. Omit revision to read the current card.');
  return { revision };
}
