import { appendFileSync } from 'node:fs';

const DEFAULT_API_BASE_URL = 'https://stemsplit.io/api/v1';
const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED']);

export class StemSplitActionError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'StemSplitActionError';
    this.status = status;
    this.code = code;
  }
}

export function getInputs(env = process.env) {
  const apiKey = requiredInput(env, 'API_KEY');
  const operation = input(env, 'OPERATION') || 'create-job';
  const sourceUrl =
    operation === 'balance' ? '' : requiredInput(env, 'SOURCE_URL');
  const outputType = (input(env, 'OUTPUT_TYPE') || 'BOTH').toUpperCase();
  const quality = (input(env, 'QUALITY') || 'BEST').toUpperCase();
  const outputFormat = (input(env, 'OUTPUT_FORMAT') || 'MP3').toUpperCase();
  const denoiseVocals = parseBoolean(input(env, 'DENOISE_VOCALS') || 'false');
  const wait = parseBoolean(input(env, 'WAIT') || 'false');
  const timeoutSeconds = Number(input(env, 'TIMEOUT_SECONDS') || '300');
  const apiBaseUrl = (input(env, 'API_BASE_URL') || DEFAULT_API_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const metadataRaw = input(env, 'METADATA');
  let metadata;

  if (metadataRaw) {
    try {
      metadata = JSON.parse(metadataRaw);
      if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) {
        throw new Error('metadata must be a JSON object');
      }
    } catch (error) {
      throw new StemSplitActionError(
        error instanceof Error ? error.message : 'Invalid metadata JSON',
        0,
        'CONFIG_ERROR',
      );
    }
  }

  return {
    apiKey,
    operation,
    sourceUrl,
    outputType,
    quality,
    outputFormat,
    denoiseVocals,
    wait,
    timeoutSeconds,
    apiBaseUrl,
    ...(metadata ? { metadata } : {}),
  };
}

export async function getBalance(inputs, fetchImpl = globalThis.fetch) {
  return parseApiResponse(
    await fetchImpl(`${inputs.apiBaseUrl}/balance`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${inputs.apiKey}`,
      },
    }),
  );
}

export async function createJob(inputs, fetchImpl = globalThis.fetch) {
  const body = {
    sourceUrl: inputs.sourceUrl,
    outputType: inputs.outputType,
    quality: inputs.quality,
    outputFormat: inputs.outputFormat,
    denoiseVocals: inputs.denoiseVocals,
  };

  if (inputs.metadata) {
    body.metadata = inputs.metadata;
  }

  return parseApiResponse(
    await fetchImpl(`${inputs.apiBaseUrl}/jobs`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${inputs.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }),
  );
}

export async function getJob(inputs, jobId, fetchImpl = globalThis.fetch) {
  return parseApiResponse(
    await fetchImpl(`${inputs.apiBaseUrl}/jobs/${encodeURIComponent(jobId)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${inputs.apiKey}`,
      },
    }),
  );
}

export async function waitForJob(
  inputs,
  jobId,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
) {
  const deadline = Date.now() + inputs.timeoutSeconds * 1000;

  while (true) {
    const job = await getJob(inputs, jobId, fetchImpl);
    if (TERMINAL_STATUSES.has(job.status)) {
      return job;
    }

    if (Date.now() >= deadline) {
      throw new StemSplitActionError(
        `Timed out waiting for job ${jobId}`,
        0,
        'TIMEOUT',
      );
    }

    await sleep(Math.min(5000, Math.max(0, deadline - Date.now())));
  }
}

export async function runAction({
  env = process.env,
  fetchImpl = globalThis.fetch,
  setOutput = defaultSetOutput,
  info = console.log,
  sleep = defaultSleep,
} = {}) {
  const inputs = getInputs(env);

  if (inputs.operation === 'balance') {
    const balance = await getBalance(inputs, fetchImpl);
    setOutput('balance-seconds', String(balance.balanceSeconds));
    setOutput('balance-formatted', balance.balanceFormatted);
    setOutput('result-json', JSON.stringify(balance));
    return;
  }

  const created = await createJob(inputs, fetchImpl);
  info(`Created StemSplit job ${created.id}`);

  const result = inputs.wait
    ? await waitForJob(inputs, created.id, fetchImpl, sleep)
    : created;

  setOutput('job-id', result.id);
  setOutput('status', result.status);
  setOutput('result-json', JSON.stringify(result));
}

async function parseApiResponse(response) {
  const payload = await response.json().catch(() => ({}));

  if (response.ok && !payload.error) {
    return payload;
  }

  if (payload.error) {
    throw new StemSplitActionError(
      payload.error.message,
      response.status,
      payload.error.code,
    );
  }

  throw new StemSplitActionError(
    `StemSplit API request failed with status ${response.status}`,
    response.status,
    'HTTP_ERROR',
  );
}

function input(env, name) {
  return env[`INPUT_${name}`]?.trim();
}

function requiredInput(env, name) {
  const value = input(env, name);
  if (!value) {
    throw new StemSplitActionError(
      `Missing required input ${name.toLowerCase().replaceAll('_', '-')}`,
      0,
      'CONFIG_ERROR',
    );
  }
  return value;
}

function parseBoolean(value) {
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function defaultSleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function defaultSetOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
    return;
  }
  console.log(`${name}=${value}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runAction().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
