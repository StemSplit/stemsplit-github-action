import assert from 'node:assert/strict';
import test from 'node:test';

import {
  StemSplitActionError,
  createJob,
  getBalance,
  getInputs,
  runAction,
  waitForJob,
} from '../src/main.js';

test('getInputs reads GitHub Action inputs from env', () => {
  const env = {
    INPUT_API_KEY: 'sk_live_test_123',
    INPUT_OPERATION: 'create-job',
    INPUT_SOURCE_URL: 'https://example.com/song.mp3',
    INPUT_OUTPUT_TYPE: 'four_stems',
    INPUT_QUALITY: 'best',
    INPUT_OUTPUT_FORMAT: 'mp3',
    INPUT_WAIT: 'true',
    INPUT_TIMEOUT_SECONDS: '120',
    INPUT_API_BASE_URL: 'https://stemsplit.io/api/v1/',
    INPUT_METADATA: '{"workflow":"ci"}',
  };

  assert.deepEqual(getInputs(env), {
    apiKey: 'sk_live_test_123',
    operation: 'create-job',
    sourceUrl: 'https://example.com/song.mp3',
    outputType: 'FOUR_STEMS',
    quality: 'BEST',
    outputFormat: 'MP3',
    denoiseVocals: false,
    wait: true,
    timeoutSeconds: 120,
    apiBaseUrl: 'https://stemsplit.io/api/v1',
    metadata: { workflow: 'ci' },
  });
});

test('getBalance calls balance endpoint', async () => {
  const requests = [];
  const balance = await getBalance(
    {
      apiKey: 'sk_live_test_123',
      apiBaseUrl: 'https://api.example.test/v1',
    },
    async (url, init) => {
      requests.push({ url, init });
      return jsonResponse({
        balanceSeconds: 300,
        balanceMinutes: 5,
        balanceFormatted: '5 minutes',
      });
    },
  );

  assert.equal(balance.balanceSeconds, 300);
  assert.equal(requests[0].url, 'https://api.example.test/v1/balance');
  assert.equal(requests[0].init.headers.Authorization, 'Bearer sk_live_test_123');
});

test('createJob posts sourceUrl body', async () => {
  const requests = [];
  const job = await createJob(
    {
      apiKey: 'sk_live_test_123',
      sourceUrl: 'https://example.com/song.mp3',
      outputType: 'BOTH',
      quality: 'BEST',
      outputFormat: 'MP3',
      denoiseVocals: true,
      wait: false,
      timeoutSeconds: 300,
      apiBaseUrl: 'https://api.example.test/v1',
      metadata: { run: '1' },
    },
    async (url, init) => {
      requests.push({ url, init });
      return jsonResponse(
        {
          id: 'job_123',
          status: 'PENDING',
          progress: 0,
        },
        201,
      );
    },
  );

  assert.equal(job.id, 'job_123');
  assert.equal(requests[0].url, 'https://api.example.test/v1/jobs');
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    sourceUrl: 'https://example.com/song.mp3',
    outputType: 'BOTH',
    quality: 'BEST',
    outputFormat: 'MP3',
    denoiseVocals: true,
    metadata: { run: '1' },
  });
});

test('waitForJob polls until COMPLETED', async () => {
  let attempts = 0;
  const job = await waitForJob(
    {
      apiKey: 'sk_live_test_123',
      apiBaseUrl: 'https://api.example.test/v1',
      timeoutSeconds: 1,
    },
    'job_123',
    async () => {
      attempts += 1;
      return jsonResponse({
        id: 'job_123',
        status: attempts === 1 ? 'PROCESSING' : 'COMPLETED',
        outputs: { vocals: { url: 'https://cdn.example.com/vocals.mp3' } },
      });
    },
    async () => {},
  );

  assert.equal(attempts, 2);
  assert.equal(job.status, 'COMPLETED');
});

test('runAction writes job outputs', async () => {
  const outputs = [];
  const logs = [];

  await runAction({
    env: {
      INPUT_API_KEY: 'sk_live_test_123',
      INPUT_SOURCE_URL: 'https://example.com/song.mp3',
      INPUT_WAIT: 'false',
    },
    fetchImpl: async () =>
      jsonResponse(
        {
          id: 'job_123',
          status: 'PENDING',
        },
        201,
      ),
    setOutput: (name, value) => outputs.push([name, value]),
    info: (message) => logs.push(message),
  });

  assert.deepEqual(outputs, [
    ['job-id', 'job_123'],
    ['status', 'PENDING'],
    ['result-json', '{"id":"job_123","status":"PENDING"}'],
  ]);
  assert.equal(logs[0], 'Created StemSplit job job_123');
});

test('runAction supports balance operation', async () => {
  const outputs = [];

  await runAction({
    env: {
      INPUT_API_KEY: 'sk_live_test_123',
      INPUT_OPERATION: 'balance',
    },
    fetchImpl: async () =>
      jsonResponse({
        balanceSeconds: 300,
        balanceFormatted: '5 minutes',
      }),
    setOutput: (name, value) => outputs.push([name, value]),
    info: () => {},
  });

  assert.deepEqual(outputs, [
    ['balance-seconds', '300'],
    ['balance-formatted', '5 minutes'],
    ['result-json', '{"balanceSeconds":300,"balanceFormatted":"5 minutes"}'],
  ]);
});

test('API errors raise typed errors', async () => {
  await assert.rejects(
    createJob(
      {
        apiKey: 'sk_live_test_123',
        sourceUrl: 'https://example.com/song.mp3',
        outputType: 'BOTH',
        quality: 'BEST',
        outputFormat: 'MP3',
        denoiseVocals: false,
        wait: false,
        timeoutSeconds: 300,
        apiBaseUrl: 'https://stemsplit.io/api/v1',
      },
      async () =>
        jsonResponse(
          {
            error: {
              code: 'INVALID_API_KEY',
              message: 'Invalid API key.',
            },
          },
          401,
        ),
    ),
    (error) =>
      error instanceof StemSplitActionError &&
      error.status === 401 &&
      error.code === 'INVALID_API_KEY',
  );
});

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}
