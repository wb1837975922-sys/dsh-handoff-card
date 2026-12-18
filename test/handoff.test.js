import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateWriteInput, validateReadInput, HandoffInputError } from '../lib/validation.js';
import { handoffPaths, writeHandoff, readHandoff, readState } from '../lib/store.js';
import { createTools, apply, inject, name, READ_PARAMETERS, WRITE_PARAMETERS, TEXT_OUTPUT } from '../index.js';

async function workspace(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-handoff-card-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function input(overrides = {}) {
  return {
    expectedRevision: 0,
    goal: 'Produce a verified incident report.',
    state: '10:20 evidence is loaded; no conclusion has been issued yet.',
    decisions: [],
    claims: [],
    unresolved: [],
    nextActions: ['Verify the latest source before replying.'],
    avoid: [],
    sources: [],
    ...overrides,
  };
}

function fixed(overrides = {}) {
  return { writerSessionId: 'session-test', now: new Date('2026-12-18T08:00:00.000Z'), ...overrides };
}

test('create, persist and render a full card', async (t) => {
  const cwd = await workspace(t);
  const verbatim = '不得建议重启 prod-db-01。\n第二行：保留 **原话** 和 ```` 反引号。  ';
  const second = '窗口过期后只能冻结；不得抄手机号，只用脱敏 C-***-17。';
  const result = await writeHandoff(cwd, input({
    constraintsToAdd: [verbatim, second],
    doneWhen: 'A reviewer can repeat the check.',
    asOf: '2026-03-18 10:32 UTC+8',
    phase: 'investigating',
    decisions: [{ decision: 'Do not deploy v3.4.3.', reason: 'Release gate not re-approved.', evidence: ['E-23'] }],
    claims: [
      { statement: 'The old maintenance task held the lock.', status: 'verified', evidence: ['E-13', 'E-17'] },
      { statement: 'The release was only an amplifier.', status: 'inferred', evidence: ['E-15'] },
      { statement: 'Root cause of the trigger is unknown.', status: 'unverified' },
    ],
    unresolved: [{ question: 'Who scheduled the old task?', nextCheck: 'Ask the task owner and inspect its scheduler record.' }],
    avoid: ['Do not restart the database.'],
    sources: [{ id: 'E-13', locator: 'packets/stage2/01_evidence_register.md#E-13', note: 'Direct lock observation.' }],
  }), fixed());

  assert.equal(result.revision, 1);
  assert.match(result.text, /Handoff card saved — revision 1/);
  assert.match(result.text, /added: C1, C2/);
  const loaded = await readState(cwd);
  assert.equal(loaded.revision, 1);
  assert.deepEqual(loaded.constraints, [{ id: 'C1', text: verbatim }, { id: 'C2', text: second }]);
  assert.equal(loaded.updatedAt, '2026-12-18T08:00:00.000Z');
  assert.equal(loaded.writerSessionId, 'session-test');
  assert.equal(loaded.claims[0].status, 'verified');

  const shown = await readHandoff(cwd);
  assert.equal(shown.revision, 1);
  assert.equal(shown.currentRevision, 1);
  assert.match(shown.text, /^# Task handoff — revision 1/);
  assert.ok(shown.text.includes(verbatim));
  assert.match(shown.text, /\*\*\[verified\]\*\* The old maintenance task held the lock/);
  assert.match(shown.text, /\*\*\[inferred\]\*\*/);
  assert.match(shown.text, /\*\*\[unverified\]\*\* Root cause/);
  assert.match(shown.text, /\*\*Why:\*\* Release gate not re-approved/);
  assert.match(shown.text, /E-13\] `packets\/stage2\/01_evidence_register.md#E-13`/);
  // A backtick-heavy constraint gets a longer fence and is still enclosed verbatim.
  assert.ok(shown.text.includes('`````text\n' + verbatim + '\n`````'));

  const paths = handoffPaths(cwd);
  assert.equal(await fs.readFile(paths.markdown, 'utf8'), result.markdown);
  assert.equal(await fs.readFile(paths.revision(1), 'utf8'), result.markdown);
  assert.deepEqual(JSON.parse(await fs.readFile(paths.state, 'utf8')), loaded);
  assert.deepEqual((await fs.readdir(paths.history)), ['revision-0001.md']);
});

test('all required reasoning sections and the verified-evidence rule are enforced', () => {
  for (const field of ['decisions', 'claims', 'unresolved', 'nextActions', 'avoid', 'sources']) {
    const value = input();
    delete value[field];
    assert.throws(() => validateWriteInput(value), new RegExp(field + '.*required'));
  }
  assert.throws(() => validateWriteInput(input({
    claims: [{ statement: 'Unsupported assertion.', status: 'verified' }],
  })), /verified.*cites no evidence/s);
  assert.throws(() => validateWriteInput(input({
    claims: [{ statement: 'Unknown status.', status: 'certain' }],
  })), /status must be/);
  // Inferred and unverified claims do not have to cite; inference is explicitly labelled.
  const ok = validateWriteInput(input({
    claims: [
      { statement: 'A conclusion.', status: 'inferred' },
      { statement: 'A hypothesis.', status: 'unverified', evidence: [] },
    ],
  }));
  assert.equal(ok.claims[0].status, 'inferred');
  assert.deepEqual(ok.claims[1].evidence, []);

  assert.throws(() => validateWriteInput(input({ someUnknownField: true })), /unknown field/);
  assert.throws(() => validateWriteInput(input({ expectedRevision: -1 })), /expectedRevision/);
  assert.throws(() => validateWriteInput(input({ expectedRevision: 1.5 })), /expectedRevision/);
  assert.throws(() => validateWriteInput(input({ goal: '   ' })), /goal.*blank/);
  assert.throws(() => validateWriteInput(input({ sources: [
    { id: 'E-1', locator: 'a' }, { id: 'E-1', locator: 'b' },
  ] })), /Duplicate source id/);
  assert.throws(() => validateWriteInput(input({ sources: [{ id: 'has space', locator: 'a' }] })), /must start with a letter/);
  assert.throws(() => validateWriteInput(input({ sources: [{ id: 'E-1', locator: 'a\nb' }] })), /single line/);
  assert.throws(() => validateWriteInput(input({ unresolved: [{ question: 'Q?', nextCheck: ' ' }] })), /nextCheck.*blank/);
  assert.throws(() => validateWriteInput(input({ constraintsToAdd: ['  '] })), /must not be blank/);
  assert.throws(() => validateWriteInput(input({ revokeConstraints: [{ id: 'X1', reason: 'changed' }] })), /must be an active constraint id/);
  // Attempting to overwrite the special append-only field is an error, not a silent drop.
  assert.throws(() => validateWriteInput({ ...input(), constraints: [] }), /unknown field.*constraints/);
});

test('constraints are inherited verbatim and only explicit revocation retires them', async (t) => {
  const cwd = await workspace(t);
  const firstText = '第一条：不能重启生产数据库。\n（原文含标点）';
  const secondText = 'Second: never quote a full phone number.';
  const thirdText = 'New constraint: report in Chinese.';
  await writeHandoff(cwd, input({ constraintsToAdd: [firstText, secondText] }), fixed());

  const second = await writeHandoff(cwd, input({
    expectedRevision: 1,
    state: 'Next checkpoint.',
    constraintsToAdd: [thirdText],
    claims: [],
  }), fixed());
  assert.equal(second.revision, 2);
  assert.deepEqual(second.state.constraints.map((c) => c.id), ['C1', 'C2', 'C3']);
  assert.equal(second.state.constraints[0].text, firstText);
  assert.equal(second.state.constraints[1].text, secondText);

  const third = await writeHandoff(cwd, input({
    expectedRevision: 2,
    state: 'After the user changed one instruction.',
    revokeConstraints: [{ id: 'C2', reason: 'The user explicitly changed the reporting instruction.' }],
  }), fixed());
  assert.deepEqual(third.state.constraints.map((c) => c.id), ['C1', 'C3']);
  assert.equal(third.state.revokedConstraints.length, 1);
  assert.equal(third.state.revokedConstraints[0].id, 'C2');
  assert.equal(third.state.revokedConstraints[0].revokedAtRevision, 3);
  assert.match(third.markdown, /Revoked constraints — history only/);
  assert.ok(third.markdown.includes(secondText));

  const fourth = await writeHandoff(cwd, input({ expectedRevision: 3, state: 'Still later.' }), fixed());
  assert.deepEqual(fourth.state.constraints.map((c) => c.id), ['C1', 'C3']);
  assert.equal(fourth.state.revokedConstraints.length, 1);
  assert.equal(fourth.state.constraints[0].text, firstText);
  assert.equal(fourth.state.constraints[1].text, thirdText);
  const prior = await readHandoff(cwd, { revision: 2 });
  assert.match(prior.text, /^Historical snapshot — revision 2 \(current revision is 4\)/);
  assert.ok(prior.text.includes(secondText));
  assert.ok(!prior.text.includes('After the user changed one instruction.'));

  await assert.rejects(writeHandoff(cwd, input({ expectedRevision: 4, constraintsToAdd: [secondText] }), fixed()), /already revoked/);
  await assert.rejects(writeHandoff(cwd, input({ expectedRevision: 4, constraintsToAdd: [firstText] }), fixed()), /already active as C1/);
  await assert.rejects(writeHandoff(cwd, input({ expectedRevision: 4, revokeConstraints: [{ id: 'C99', reason: 'bad' }] }), fixed()), /not an active constraint/);
  await assert.rejects(writeHandoff(cwd, input({ expectedRevision: 4, revokeConstraints: [{ id: 'C1' }] }), fixed()), /reason/);
  assert.equal((await readState(cwd)).revision, 4);
  assert.equal((await readState(cwd)).constraints.length, 2);
});

test('stale writes are refused without changing the committed card', async (t) => {
  const cwd = await workspace(t);
  await assert.rejects(writeHandoff(cwd, input({ expectedRevision: 1 }), fixed()), /no card exists/);
  await writeHandoff(cwd, input({ constraintsToAdd: ['Keep me.'] }), fixed());
  await assert.rejects(writeHandoff(cwd, input({ expectedRevision: 0 }), fixed()), /already exists at revision 1/);
  await assert.rejects(writeHandoff(cwd, input({ expectedRevision: 2, state: 'Should not land.', constraintsToAdd: ['Uncommitted.'] }), fixed()), /stale revision \(expected 2, current 1\)/);
  let state = await readState(cwd);
  assert.equal(state.revision, 1);
  assert.equal(state.state, input().state);
  assert.deepEqual(state.constraints.map((c) => c.text), ['Keep me.']);
  assert.deepEqual(await fs.readdir(handoffPaths(cwd).history), ['revision-0001.md']);
});

test('two simultaneous writes at the same expected revision: exactly one wins', async (t) => {
  const cwd = await workspace(t);
  await writeHandoff(cwd, input(), fixed());
  const [a, b] = await Promise.allSettled([
    writeHandoff(cwd, input({ expectedRevision: 1, state: 'Writer A state.' }), fixed()),
    writeHandoff(cwd, input({ expectedRevision: 1, state: 'Writer B state.' }), fixed()),
  ]);
  const fulfilled = [a, b].filter((x) => x.status === 'fulfilled');
  const rejected = [a, b].filter((x) => x.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason.message, /stale revision/);
  const state = await readState(cwd);
  assert.equal(state.revision, 2);
  assert.ok(['Writer A state.', 'Writer B state.'].includes(state.state));
  assert.deepEqual((await fs.readdir(handoffPaths(cwd).history)).sort(), ['revision-0001.md', 'revision-0002.md']);
  await fs.access(handoffPaths(cwd).lock).then(() => assert.fail('lock left behind')).catch((e) => assert.equal(e.code, 'ENOENT'));
});

test('missing cards, historical reads, malformed state and no-workspace messages', async (t) => {
  const cwd = await workspace(t);
  const empty = await readHandoff(cwd);
  assert.equal(empty.revision, null);
  assert.equal(empty.state, null);
  assert.match(empty.text, /No handoff card exists/);
  await assert.rejects(readHandoff(cwd, { revision: 1 }), /does not exist/);
  await writeHandoff(cwd, input({ goal: 'Goal one', state: 'State one.' }), fixed());
  await writeHandoff(cwd, input({ expectedRevision: 1, goal: 'Goal two', state: 'State two.' }), fixed());
  const current = await readHandoff(cwd);
  assert.match(current.text, /^# Task handoff — revision 2/);
  assert.ok(!current.text.includes('State one.'));
  const old = await readHandoff(cwd, { revision: 1 });
  assert.match(old.text, /^Historical snapshot — revision 1 \(current revision is 2\)/);
  assert.ok(old.text.includes('State one.'));
  assert.equal((await readHandoff(cwd, { revision: 2 })).text, current.text);
  await assert.rejects(readHandoff(cwd, { revision: 3 }), /does not exist; current revision is 2/);
  assert.deepEqual(validateReadInput(undefined), {});
  assert.deepEqual(validateReadInput({ revision: 1 }), { revision: 1 });
  assert.throws(() => validateReadInput({ revision: 0 }), /revision must be >= 1/);
  assert.throws(() => validateReadInput({ revision: '1' }), /must be an integer/);
  assert.throws(() => validateReadInput({ unknown: 1 }), /unknown field/);

  // Manual corruption is surfaced, not silently treated as an empty card.
  const broken = await workspace(t);
  await fs.mkdir(handoffPaths(broken).root, { recursive: true });
  await fs.writeFile(handoffPaths(broken).state, '{ not valid JSON', 'utf8');
  await assert.rejects(readHandoff(broken), /Cannot read .*card\.json.*not valid JSON/);
});

test('DSH raw ToolDefinition contract: registration, cwd resolution, output rendering', async (t) => {
  const cwd = await workspace(t);
  const registered = [];
  const ctx = {
    tools: { register(tool) { registered.push(tool); return () => {}; } },
    workingDirectory: { async ensure(agent, signal) {
      assert.equal(agent.session.id, 'session-test');
      assert.ok(signal instanceof AbortSignal);
      return cwd;
    } },
  };
  apply(ctx);
  assert.equal(name, 'handoff-card');
  assert.deepEqual(inject, ['tools', 'workingDirectory']);
  assert.deepEqual(registered.map((tool) => tool.name), ['handoff_read', 'handoff_write']);
  const read = registered[0];
  const write = registered[1];
  for (const tool of registered) {
    assert.equal(typeof tool.execute, 'function');
    assert.equal(tool.output, TEXT_OUTPUT);
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(typeof tool.parameters, 'object');
    assert.equal(tool.parameters.type, 'object');
    assert.equal(tool.parameters.additionalProperties, false);
    JSON.stringify(tool.parameters);
    JSON.stringify(tool.output.schema);
  }
  assert.equal(read.isConcurrencySafe({}), true);
  assert.equal(write.isConcurrencySafe({}), false);
  assert.ok(WRITE_PARAMETERS.required.includes('claims'));
  assert.ok(!WRITE_PARAMETERS.required.includes('constraintsToAdd'));
  assert.ok(!('minLength' in WRITE_PARAMETERS.properties.goal));
  const exec = { agent: { session: { id: 'session-test' } }, signal: new AbortController().signal };

  const noCard = await read.execute({}, exec);
  assert.equal(typeof noCard.text, 'string');
  assert.match(noCard.text, /No handoff card exists/);
  assert.match(noCard.text, /card\.json/);
  assert.deepEqual(read.output.render({}, noCard), [{ type: 'text', text: noCard.text }]);

  const receipt = await write.execute(input({
    goal: 'Integration path goal.',
    claims: [{ statement: 'Observed.', status: 'verified', evidence: ['E-1'] }],
    sources: [{ id: 'E-1', locator: 'inspect.txt:1', note: 'Direct observation.' }],
  }), exec);
  assert.match(receipt.text, /revision 1/);
  const got = await read.execute({}, exec);
  assert.match(got.text, /Integration path goal\./);
  assert.match(got.text, /\[verified\]/);
  assert.equal((await readState(cwd)).writerSessionId, 'session-test');
  assert.ok((await readState(cwd)).revision === 1);
  await assert.rejects(write.execute(input({ expectedRevision: 0 }), exec), /already exists/);

  await assert.rejects(read.execute({}, { signal: new AbortController().signal }), /requires an active agent session/);
  const noWorkspace = { agent: { session: { id: 'x' } }, signal: new AbortController().signal };
  await assert.rejects(createTools({ ...ctx, workingDirectory: { async ensure() { return undefined; } } })[0].execute({}, noWorkspace), /no current workspace/);
});

test('DSH schemas stay inside the enforced JSON Schema keyword subset', () => {
  const allowed = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples']);
  const scalars = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
  function visit(node, at) {
    assert.equal(typeof node, 'object', at);
    for (const key of Object.keys(node)) assert.ok(allowed.has(key), at + ' uses unsupported keyword ' + key);
    if (node.type !== undefined) assert.ok(scalars.has(node.type), at + '.type');
    if (node.required !== undefined) {
      assert.ok(Array.isArray(node.required), at + '.required');
      for (const field of node.required) assert.ok(Object.hasOwn(node.properties ?? {}, field), at + '.required has undeclared ' + field);
    }
    if (node.properties) for (const [field, schema] of Object.entries(node.properties)) visit(schema, at + '.' + field);
    if (node.items) visit(node.items, at + '[]');
    if (node.enum) assert.ok(node.enum.length >= 1);
  }
  visit(WRITE_PARAMETERS, 'handoff_write');
  visit(READ_PARAMETERS, 'handoff_read');
  visit(TEXT_OUTPUT.schema, 'text output');
});
