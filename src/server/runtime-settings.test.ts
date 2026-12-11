import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRuntimeSettings } from './runtime-settings.ts';

test('runtime settings replace and persist the API key without returning it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'toscan-settings-'));
  const file = join(directory, 'settings.json');
  try {
    const settings = createRuntimeSettings({
      TOSCAN_MODEL_API_KEY: 'initial-secret',
      TOSCAN_MODEL_NAME: 'deepseek-flash',
    }, file);
    assert.equal(settings.get().apiKeyConfigured, true);
    assert.equal(JSON.stringify(settings.get()).includes('initial-secret'), false);

    const saved = settings.update({
      apiFormat: 'openai-chat',
      baseUrl: 'http://localhost:3001/v1',
      apiKey: 'replacement-secret',
      model: 'gpt-4.1',
      thinking: 'disabled',
      reasoningEffort: 'high',
      modelTimeoutMs: 90000,
      analysisTimeoutMs: 120000,
      maxLookupRounds: 1,
    });
    assert.equal(saved.baseUrl, 'http://localhost:3001/v1');
    assert.equal(saved.model, 'gpt-4.1');
    assert.equal(JSON.stringify(saved).includes('replacement-secret'), false);
    assert.match(await readFile(file, 'utf8'), /replacement-secret/);

    const restored = createRuntimeSettings({}, file);
    assert.equal(restored.get().model, 'gpt-4.1');
    assert.equal(restored.get().apiKeyConfigured, true);
    assert.ok(restored.forTurn().analyze);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('an analysis cannot start until a key is configured', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'toscan-settings-'));
  try {
    const settings = createRuntimeSettings({}, join(directory, 'settings.json'));
    assert.equal(settings.get().apiKeyConfigured, false);
    assert.equal(settings.forTurn().analyze, undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
