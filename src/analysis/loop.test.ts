import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAnalyze, AnalysisError } from './index.ts';
import { createChatModel } from './model.ts';
import type { ModelInput, ModelResult, ModelToolCall } from './model.ts';
import type { RelatedResult } from './contracts.ts';
import { loadFixture } from './fixtures/index.ts';

const signal = () => new AbortController().signal;
const answer = (content: string): ModelResult => ({ type: 'answer', message: { role: 'assistant', content } });
const call = (id: string, ids = ['c1'], name = 'readRelated'): ModelToolCall => ({
  id, type: 'function', function: { name, arguments: JSON.stringify({ candidateIds: ids }) },
});
const toolReply = (...calls: ModelToolCall[]): ModelResult => ({
  type: 'tool_calls', message: { role: 'assistant', content: null, reasoning_content: 'preserve this reasoning', tool_calls: calls },
});
const outputs = (request: ModelInput) => request.messages.filter(message => message.role === 'tool').map(message => ({
  id: message.tool_call_id, body: JSON.parse(message.content),
}));

for (const name of ['complete', 'missing', 'related'] as const) {
  test(`fixture ${name} exercises its intended tool path with no network`, async () => {
    const fixture = loadFixture(name);
    const before = structuredClone(fixture.input);
    const reads: string[][] = [];
    const requests: ModelInput[] = [];
    const draft = await createAnalyze({ generate: async request => {
      requests.push(request);
      return fixture.mockModel.generate(request);
    } })(fixture.input, { signal: signal(), readRelated: async ids => {
      reads.push(ids);
      return fixture.readRelated(ids);
    } });
    assert.deepEqual(draft, JSON.parse(fixture.mockOutput));
    assert.deepEqual(fixture.input, before);
    assert.deepEqual(reads, name === 'complete' ? [] : [['c1']]);
    assert.equal(requests.length, name === 'complete' ? 1 : 2);
    if (name !== 'complete') {
      assert.deepEqual(requests[1].messages.map(message => message.role), ['system', 'user', 'assistant', 'tool']);
      const result = outputs(requests[1])[0].body.results[0];
      assert.equal(result.result.ok, name === 'related');
      if (name === 'related') assert.equal(result.result.material.document.id, 'd2');
      else assert.equal(result.result.code, 'FETCH_FAILED');
    }
  });
}

test('two successive reads register new candidates and preserve first document snapshots', async () => {
  const fixture = loadFixture('related');
  const d2Result = (await fixture.readRelated(['c1']))[0];
  assert.ok('result' in d2Result && d2Result.result.ok);
  const d2 = d2Result.result.material;
  d2.candidates.push({ id: 'c2', url: 'https://example.org/extra', label: 'extra' });
  let round = 0;
  const reads: string[][] = [];
  const draft = await createAnalyze({ generate: async request => {
    round++;
    if (round === 1) return toolReply(call('one'));
    if (round === 2) {
      assert.equal(outputs(request)[0].body.results[0].result.material.candidates[0].id, 'c2');
      return toolReply(call('two', ['c2']));
    }
    assert.equal(request.allowTools, false);
    assert.match(request.messages.at(-1)!.content!, /轮次已用尽/);
    assert.deepEqual(outputs(request)[1].body.results[0].result.material, d2);
    return answer(fixture.mockOutput);
  } })(fixture.input, { signal: signal(), readRelated: async ids => {
    reads.push(ids);
    return ids.map(candidateId => ({ candidateId, result: { ok: true, material: candidateId === 'c1' ? d2 : {
      ...d2, document: { ...d2.document, paragraphs: [{ id: 'p1', section: null, text: 'later different snapshot' }] },
    } } }));
  } });
  assert.deepEqual(reads, [['c1'], ['c2']]);
  assert.equal(round, 3);
  assert.deepEqual(draft, JSON.parse(fixture.mockOutput));
});

test('a long related list fits alongside the seed and retains citable original paragraphs', async () => {
  const fixture = loadFixture('related');
  const [entry] = await fixture.readRelated(['c1']);
  assert.ok('result' in entry && entry.result.ok);
  const original = entry.result.material.document.paragraphs;
  const quote = original[0];
  for (let i = 0; i < 900; i++) {
    original.push({ id: 'other-' + i, section: null, text: '无关说明'.repeat(30) });
  }
  let rounds = 0;
  await createAnalyze({ generate: async request => {
    if (++rounds === 1) return toolReply(call('one'));
    const result = outputs(request)[0].body;
    assert.ok(result.excerptNotice);
    const paragraphs = result.results[0].result.material.document.paragraphs;
    assert.deepEqual(paragraphs[0], quote);
    assert.ok(paragraphs.length < original.length);
    assert.ok(JSON.stringify(request.messages).length < 60000);
    return answer(fixture.mockOutput);
  } })(fixture.input, { signal: signal(), readRelated: async () => [entry] });
  assert.equal(rounds, 2);
  assert.equal(original.length, 901);
});

test('parallel requests batch once, deduplicate IDs and pair every tool result', async () => {
  const fixture = loadFixture('related');
  const root = fixture.input.seedResults[0];
  assert.ok(root.ok);
  root.material.candidates.push({ id: 'c2', url: 'https://example.org/second', label: 'second' });
  let rounds = 0;
  const reads: string[][] = [];
  await createAnalyze({ generate: async request => {
    if (++rounds === 1) return toolReply(call('one', ['c1', 'c1']), call('two', ['c1', 'c2']));
    const results = outputs(request);
    assert.deepEqual(results.map(result => result.id), ['one', 'two']);
    assert.deepEqual(results.map(result => result.body.results.map((entry: RelatedResult) => entry.candidateId)), [['c1'], ['c1', 'c2']]);
    return answer(fixture.mockOutput);
  } })(fixture.input, { signal: signal(), readRelated: async ids => {
    reads.push(ids);
    return [...await fixture.readRelated(['c1']), { candidateId: 'c2', code: 'BUDGET_EXHAUSTED' }];
  } });
  assert.deepEqual(reads, [['c1', 'c2']]);
});

test('repeated candidate requests reuse success and failure results', async () => {
  for (const name of ['missing', 'related'] as const) {
    const fixture = loadFixture(name);
    let rounds = 0;
    let reads = 0;
    await createAnalyze({ generate: async request => {
      if (++rounds < 3) return toolReply(call(`call-${rounds}`));
      const results = outputs(request);
      assert.deepEqual(results[0].body, results[1].body);
      return answer(fixture.mockOutput);
    } })(fixture.input, { signal: signal(), readRelated: async ids => { reads++; return fixture.readRelated(ids); } });
    assert.equal(reads, 1);
  }
});

test('already supplied documents are reused without reading their candidate URLs', async () => {
  const fixture = loadFixture('complete');
  let round = 0;
  await createAnalyze({ generate: async request => {
    if (++round === 1) return toolReply(call('one'));
    assert.equal(outputs(request)[0].body.results[0].result.material.document.id, 'd2');
    return answer(fixture.mockOutput);
  } })(fixture.input, { signal: signal(), readRelated: async () => assert.fail('document already supplied') });
});

test('invalid arguments, unknown tools and unknown candidates produce feedback without executing them', async () => {
  const fixture = loadFixture('missing');
  const badArgs = ['not JSON', '{}', '{"candidateIds":[]}', '{"candidateIds":[1]}', '{"candidateIds":[" "]}', '{"candidateIds":["c1"],"url":"https://evil.example"}'];
  let round = 0;
  await createAnalyze({ generate: async request => {
    if (++round === 1) return toolReply(
      ...badArgs.map((args, index) => ({ ...call(`bad-${index}`), function: { name: 'readRelated', arguments: args } })),
      call('unknown-tool', ['c1'], 'fetch'), call('unknown-id', ['https://example.org/content-policy']),
    );
    const results = outputs(request);
    assert.equal(results.length, 8);
    assert.ok(results.slice(0, 6).every(result => result.body.error.code === 'INVALID_TOOL_ARGUMENTS'));
    assert.equal(results[6].body.error.code, 'UNKNOWN_TOOL');
    assert.equal(results[7].body.results[0].code, 'UNKNOWN_CANDIDATE');
    return answer(fixture.mockOutput);
  } })(fixture.input, { signal: signal(), readRelated: async () => assert.fail('invalid requests must not execute') });
});

test('invalid arguments can be corrected in the next tool round', async () => {
  const fixture = loadFixture('related');
  let round = 0;
  let reads = 0;
  await createAnalyze({ generate: async request => {
    if (++round === 1) return toolReply({ ...call('bad'), function: { name: 'readRelated', arguments: '{}' } });
    if (round === 2) {
      assert.equal(outputs(request)[0].body.error.code, 'INVALID_TOOL_ARGUMENTS');
      return toolReply(call('fixed'));
    }
    return answer(fixture.mockOutput);
  } })(fixture.input, { signal: signal(), readRelated: async ids => { reads++; return fixture.readRelated(ids); } });
  assert.equal(reads, 1);
  assert.equal(round, 3);
});

test('exhaustion is returned to the model and prevents subsequent new reads', async () => {
  const fixture = loadFixture('missing');
  const root = fixture.input.seedResults[0];
  assert.ok(root.ok);
  root.material.candidates.push({ id: 'c2', url: 'https://example.org/extra', label: 'extra' });
  let round = 0;
  let reads = 0;
  const draft = await createAnalyze({ generate: async request => {
    if (++round < 3) return toolReply(call(`call-${round}`, [round === 1 ? 'c1' : 'c2']));
    assert.ok(outputs(request).every(result => result.body.results[0].code === 'BUDGET_EXHAUSTED'));
    return answer(fixture.mockOutput);
  } })(fixture.input, { signal: signal(), readRelated: async ids => {
    reads++;
    return ids.map(candidateId => ({ candidateId, code: 'BUDGET_EXHAUSTED' }));
  } });
  assert.equal(reads, 1);
  assert.ok(draft.gaps.some(gap => gap.code === 'MISSING_CLAUSE'));
});

test('default tool budget plus final answer plus one repair makes at most four model calls', async () => {
  const fixture = loadFixture('related');
  for (const final of [fixture.mockOutput, 'still bad']) {
    const requests: ModelInput[] = [];
    const pending = createAnalyze({ generate: async request => {
      requests.push(request);
      const count = requests.length;
      if (count <= 2) return toolReply(call(`call-${count}`));
      return answer(count === 3 ? 'bad JSON' : final);
    } })(fixture.input, { signal: signal(), readRelated: fixture.readRelated });
    if (final === fixture.mockOutput) assert.deepEqual(await pending, JSON.parse(final));
    else await assert.rejects(pending, { code: 'INVALID_DRAFT' });
    assert.deepEqual(requests.map(request => request.allowTools), [true, true, false, false]);
    assert.equal(outputs(requests[3]).length, 2);
    assert.match(requests[3].messages.at(-1)!.content!, /JSON 无法解析/);
  }
});

test('zero rounds, exhausted rounds and repair mode reject further tool requests', async () => {
  const fixture = loadFixture('related');
  for (const mode of ['zero', 'exhausted', 'repair'] as const) {
    let calls = 0;
    const pending = createAnalyze({ generate: async () => {
      calls++;
      return mode === 'repair' && calls === 1 ? answer('bad') : toolReply(call(`call-${calls}`));
    } }, { maxToolRounds: mode === 'zero' ? 0 : 1 })(fixture.input, { signal: signal(), readRelated: fixture.readRelated });
    await assert.rejects(pending, { code: 'MODEL_RESPONSE_INVALID' });
    assert.equal(calls, mode === 'zero' ? 1 : 2);
  }
  for (const maxToolRounds of [-1, 1.5, Infinity, NaN]) {
    assert.throws(() => createAnalyze(fixture.mockModel, { maxToolRounds }), { code: 'INVALID_CONFIG' });
  }
});

test('reused tool call IDs are rejected before another execution', async () => {
  const fixture = loadFixture('related');
  let reads = 0;
  await assert.rejects(createAnalyze({ generate: async () => toolReply(call('same')) })(fixture.input, {
    signal: signal(), readRelated: async ids => { reads++; return fixture.readRelated(ids); },
  }), { code: 'MODEL_RESPONSE_INVALID' });
  assert.equal(reads, 1);
});

test('tool exceptions and mismatched results stop the loop with a sanitized error', async () => {
  const fixture = loadFixture('related');
  for (const readRelated of [
    async () => { throw new Error('secret internal error'); },
    async () => [] as RelatedResult[],
    async () => [{ candidateId: 'wrong', code: 'UNKNOWN_CANDIDATE' }] as RelatedResult[],
  ]) {
    let calls = 0;
    await assert.rejects(createAnalyze({ generate: async () => { calls++; return toolReply(call('one')); } })(fixture.input, { signal: signal(), readRelated }), error => {
      assert.ok(error instanceof AnalysisError);
      assert.equal(error.code, 'TOOL_EXECUTION_FAILED');
      assert.ok(!error.message.includes('secret'));
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('cancellation stops waiting on a tool even if it ignores the signal', async () => {
  const fixture = loadFixture('related');
  const controller = new AbortController();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let calls = 0;
  const pending = createAnalyze({ generate: async () => { calls++; return toolReply(call('one')); } })(fixture.input, {
    signal: controller.signal,
    readRelated: () => { started(); return new Promise<RelatedResult[]>(() => {}); },
  });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await ready;
  controller.abort();
  await rejected;
  assert.equal(calls, 1);
});

test('oversized tool results and replayed reasoning stop before another model request', async () => {
  const fixture = loadFixture('related');
  for (const mode of ['tool', 'reasoning'] as const) {
    let calls = 0;
    await assert.rejects(createAnalyze({ generate: async () => {
      calls++;
      const result = toolReply(call('one'));
      if (mode === 'reasoning') result.message.reasoning_content = 'x'.repeat(70_000);
      return result;
    } })(fixture.input, { signal: signal(), readRelated: async ids => {
      const results = await fixture.readRelated(ids);
      const first = results[0];
      if (mode === 'tool' && 'result' in first && first.result.ok) first.result.material.document.paragraphs[0].text = 'x'.repeat(70_000);
      return results;
    } }), { code: 'INPUT_TOO_LONG' });
    assert.equal(calls, 1);
  }
});

test('oversized tool arguments fail before executing a tool', async () => {
  const fixture = loadFixture('related');
  await assert.rejects(createAnalyze({ generate: async () => toolReply(call('one', ['x'.repeat(31_000)])) })(fixture.input, {
    signal: signal(), readRelated: async () => assert.fail('oversized call'),
  }), { code: 'MODEL_RESPONSE_INVALID' });
});

test('SDK tool loop replays reasoning and call IDs and disables tools after budget exhaustion', async () => {
  const fixture = loadFixture('related');
  const bodies: Array<{ messages: Array<Record<string, unknown>>; tools?: unknown; tool_choice?: string }> = [];
  const model = createChatModel({ baseUrl: 'https://model.example', apiKey: 'test', model: 'deepseek-flash' }, async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    const number = bodies.length;
    if (number <= 2) return Response.json({ choices: [{ finish_reason: 'tool_calls', message: {
      content: null, reasoning_content: `reasoning-${number}`, tool_calls: [call(`sdk-${number}`)],
    } }] });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: fixture.mockOutput } }] });
  });
  await createAnalyze(model)(fixture.input, { signal: signal(), readRelated: fixture.readRelated });
  assert.equal(bodies.length, 3);
  assert.ok(bodies[0].tools);
  assert.equal(bodies[0].tool_choice, 'auto');
  assert.deepEqual(bodies[1].messages[2], { role: 'assistant', content: null, reasoning_content: 'reasoning-1', tool_calls: [call('sdk-1')] });
  assert.equal(bodies[1].messages[3].tool_call_id, 'sdk-1');
  assert.equal(bodies[2].messages[4].reasoning_content, 'reasoning-2');
  assert.equal(bodies[2].messages[5].tool_call_id, 'sdk-2');
  assert.ok(!('tools' in bodies[2]));
  assert.ok(!('tool_choice' in bodies[2]));
});
