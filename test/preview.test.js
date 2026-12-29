import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  cleanupExpiredPreview,
  cleanupPreview,
  findExpiredPreviewNumbers,
  previewApiEndpoint,
  previewDetails,
  previewExpired,
  resolveManualPreview,
  resolveAutomaticPreview,
  run,
  wranglerConfig,
} from '../scripts/preview.js';
import { read } from './helpers.js';

const realFetch = globalThis.fetch;
const realEnv = { ...process.env };

function response(result, headers = {}) {
  return new Response(JSON.stringify({ success: true, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function githubResponse(result) {
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  process.env.GITHUB_TOKEN = 'test-token';
  process.env.GITHUB_REPOSITORY = 'danlangford/button.men';
  process.env.CLOUDFLARE_API_TOKEN = 'test-cloudflare-token';
  process.env.CLOUDFLARE_ACCOUNT_ID = 'test-account';
  process.env.CLOUDFLARE_ZONE_ID = 'test-zone';
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) {
    if (!(key in realEnv)) delete process.env[key];
  }
  Object.assign(process.env, realEnv);
});

test('preview deployment uses stable PR-specific names, route, assets, and production default', () => {
  assert.deepEqual(previewDetails(21), {
    number: 21,
    worker: 'button-men-pr-21',
    route: 'pr21.button.men/*',
    url: 'https://pr21.button.men',
    environment: 'preview-pr-21',
  });
  assert.equal(previewApiEndpoint(21), undefined);
  assert.deepEqual(wranglerConfig({ prNumber: 21, sourceDir: '/tmp/pr-source' }), {
    name: 'button-men-pr-21',
    main: '/tmp/pr-source/src/worker.js',
    compatibility_date: '2026-05-01',
    workers_dev: false,
    assets: {
      directory: '/tmp/pr-source/public',
      binding: 'ASSETS',
      run_worker_first: true,
    },
    routes: [{ pattern: 'pr21.button.men/*', zone_name: 'button.men' }],
  });
});

test('preview API endpoint mappings are isolated per PR and require HTTPS responder URLs', () => {
  const targets = JSON.stringify({
    21: 'https://staging.buttonweavers.example/api/responder',
    22: 'https://test.buttonweavers.example/api/responder',
  });
  assert.equal(previewApiEndpoint(21, targets), 'https://staging.buttonweavers.example/api/responder');
  assert.equal(previewApiEndpoint(22, targets), 'https://test.buttonweavers.example/api/responder');
  assert.equal(previewApiEndpoint(23, targets), undefined);
  assert.throws(() => previewApiEndpoint(21, '{"21":"http://staging.example/api/responder"}'), /HTTPS/);
  assert.throws(() => previewApiEndpoint(21, '{"21":"ftp://staging.example/api/responder"}'), /HTTPS/);
  assert.throws(() => previewDetails('21;rm -rf'), /Invalid pull request number/);
});

test('preview expires at 14 days, not before, and inactive deployments stay inactive', () => {
  const now = Date.parse('2026-09-30T00:00:00Z');
  assert.equal(previewExpired({ created_at: '2026-09-17T00:00:00Z' }, { state: 'success' }, now), false);
  assert.equal(previewExpired({ created_at: '2026-09-16T00:00:00Z' }, { state: 'success' }, now), true);
  assert.equal(previewExpired({ created_at: '2026-09-01T00:00:00Z' }, { state: 'inactive' }, now), false);
});

test('a later commit creates a fresh deployment at the same preview address', () => {
  const now = Date.parse('2026-09-30T00:00:00Z');
  const details = previewDetails(21);
  const newDeployment = { created_at: '2026-09-29T23:00:00Z' };
  assert.equal(previewExpired(newDeployment, { state: 'success' }, now), false);
  assert.equal(details.url, 'https://pr21.button.men');
  assert.equal(wranglerConfig({ prNumber: 21, sourceDir: '/tmp/pr-source' }).routes[0].pattern, details.route);
});

test('scheduled cleanup selects closed and stale active previews, not fresh or inactive ones', async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/deployments') && !parsed.searchParams.has('environment')) {
      return githubResponse([
        ...[21, 22, 23, 24, 21].map((n) => ({ environment: `preview-pr-${n}` })),
        { environment: 'production' },
      ]);
    }
    if (parsed.pathname.endsWith('/deployments')) {
      const prNumber = Number(parsed.searchParams.get('environment').slice('preview-pr-'.length));
      const createdAt = [22, 24].includes(prNumber) ? '2026-09-25T00:00:00Z' : '2026-09-10T00:00:00Z';
      return githubResponse([{ id: prNumber, created_at: createdAt }]);
    }
    if (parsed.pathname.includes('/pulls/')) {
      const number = Number(parsed.pathname.split('/').at(-1));
      return githubResponse({ ...eligiblePullRequest(), number, state: number === 24 ? 'closed' : 'open' });
    }
    if (parsed.pathname.endsWith('/statuses')) {
      const prNumber = Number(parsed.pathname.split('/').at(-2));
      return githubResponse([{ state: prNumber === 23 ? 'inactive' : 'success' }]);
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  assert.deepEqual(await findExpiredPreviewNumbers(Date.parse('2026-09-30T00:00:00Z')), [21, 24]);
});

test('scheduled cleanup rechecks deployment freshness before removing a preview', async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/deployments')) {
      return githubResponse([{ id: 123, created_at: '2026-09-29T00:00:00Z' }]);
    }
    if (parsed.pathname.endsWith('/statuses')) return githubResponse([{ state: 'success' }]);
    if (parsed.pathname.endsWith('/pulls/21')) return githubResponse(eligiblePullRequest());
    throw new Error(`Unexpected cleanup request: ${url}`);
  };
  assert.equal(await cleanupExpiredPreview(21, Date.parse('2026-09-30T00:00:00Z')), false);
});

test('cleanup removes only the matching preview route and worker', async () => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, method: init.method || 'GET' });
    if (parsed.pathname.endsWith('/workers/routes') && !init.method) {
      return response([
        { id: 'owned-route', pattern: 'pr21.button.men/*', script: 'button-men-pr-21' },
        { id: 'other-route', pattern: 'pr22.button.men/*', script: 'button-men-pr-22' },
      ]);
    }
    if (parsed.pathname.endsWith('/owned-route')) return response({ id: 'owned-route' });
    if (parsed.pathname.endsWith('/workers/scripts/button-men-pr-21')) return response({ id: 'button-men-pr-21' });
    if (parsed.pathname.endsWith('/deployments')) return githubResponse([{ id: 42 }]);
    if (parsed.pathname.endsWith('/statuses') && init.method === 'POST') {
      assert.equal(JSON.parse(init.body).state, 'inactive');
      return githubResponse({ id: 43 });
    }
    if (parsed.pathname.endsWith('/statuses')) return githubResponse([{ state: 'success' }]);
    throw new Error(`Unexpected request: ${url}`);
  };
  await cleanupPreview(21);
  assert.ok(calls.some(({ url, method }) => method === 'DELETE' && url.pathname.endsWith('/owned-route')));
  assert.ok(calls.some(({ url, method }) => method === 'DELETE' && url.pathname.endsWith('/workers/scripts/button-men-pr-21')));
  assert.ok(!calls.some(({ url }) => url.pathname.endsWith('/other-route')));
});

test('automatic preview uses a secretless PR signal and trusted main workflow', () => {
  const signal = read('.github/workflows/preview-signal.yml');
  assert.match(signal, /pull_request:/);
  assert.match(signal, /types: \[opened, reopened, synchronize, closed\]/);
  assert.match(signal, /permissions: \{\}/);
  assert.doesNotMatch(signal, /uses:.*checkout|upload-artifact|secrets\.|actions\/cache/);
  const workflow = read('.github/workflows/preview.yml');
  assert.match(workflow, /workflow_run:/);
  assert.match(workflow, /workflows: \[PR preview signal\]/);
  assert.doesNotMatch(workflow, /pull_request_target:|download-artifact|actions\/cache|npm (?:install|run)|wrangler\.jsonc/);
  const automatic = workflow.split('  automatic:')[1].split('  find_expired:')[0];
  assert.match(automatic, /ref: \$\{\{ needs.resolve_automatic.outputs.sha \}\}/);
  assert.match(automatic, /package-manager-cache: false/);
  assert.ok(automatic.indexOf('run: npm ci') < automatic.indexOf('path: pr-source'));
  assert.ok(automatic.indexOf('path: pr-source') < automatic.indexOf('name: Build preview specifications'));
  assert.ok(automatic.indexOf('name: Build preview specifications') < automatic.indexOf('run: node scripts/preview.js sync-automatic'));
  assert.doesNotMatch(automatic.slice(0, automatic.indexOf('run: node scripts/preview.js sync-automatic')), /secrets\./);
});

function eligiblePullRequest() {
  return {
    number: 21, state: 'open',
    base: { ref: 'main', repo: { full_name: process.env.GITHUB_REPOSITORY } },
    head: { ref: 'feature', sha: 'a'.repeat(40), repo: { full_name: process.env.GITHUB_REPOSITORY } },
  };
}

test('manual redeploy resolves the current same-repository main-targeted head', async () => {
  globalThis.fetch = async (url) => {
    assert.equal(new URL(url).pathname, '/repos/danlangford/button.men/pulls/21');
    return githubResponse(eligiblePullRequest());
  };
  assert.deepEqual(await resolveManualPreview('21'), { prNumber: 21, sha: 'a'.repeat(40) });
  await assert.rejects(resolveManualPreview('21', 'b'.repeat(40)), /head changed/);
  await assert.rejects(resolveManualPreview('21;echo'), /Invalid pull request number/);
});

test('manual deployment rejects closed, fork, and non-main PRs before deployment', async () => {
  const variants = [
    { state: 'closed' },
    { head: { ...eligiblePullRequest().head, repo: { full_name: 'fork/button.men' } } },
    { base: { ...eligiblePullRequest().base, ref: 'other' } },
  ];
  for (const variant of variants) {
    globalThis.fetch = async (url) => {
      assert.equal(new URL(url).pathname, '/repos/danlangford/button.men/pulls/21');
      return githubResponse({ ...eligiblePullRequest(), ...variant });
    };
    await assert.rejects(resolveManualPreview('21'), /open same-repository PR targeting main/);
  }
});

test('workflow_dispatch resolves, deploys the pinned head, and starts a fresh preview deployment', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'manual-preview-test-'));
  const cwd = process.cwd();
  try {
    process.chdir(directory);
    const bin = path.join(directory, 'node_modules', '.bin');
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, 'wrangler'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    Object.assign(process.env, {
      GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
      GITHUB_OUTPUT: path.join(directory, 'outputs'), PREVIEW_PULL_NUMBER: '21',
    });
    const deploymentCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/pulls/21')) return githubResponse(eligiblePullRequest());
      if (parsed.pathname.endsWith('/workers/routes')) return response([]);
      if (parsed.pathname.endsWith('/deployments') && init.method === 'POST') {
        deploymentCalls.push(JSON.parse(init.body));
        return githubResponse({ id: 42 });
      }
      if (parsed.pathname.endsWith('/deployments/42/statuses') && init.method === 'POST') {
        deploymentCalls.push(JSON.parse(init.body));
        return githubResponse({ id: 43 });
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const event = { inputs: { operation: 'deploy', pull_number: '21' } };
    await run('resolve', event);
    assert.equal(await readFile(process.env.GITHUB_OUTPUT, 'utf8'), `sha=${'a'.repeat(40)}\n`);
    process.env.PREVIEW_SHA = 'a'.repeat(40);
    await run('manual-deploy', event);
    assert.equal(deploymentCalls[0].ref, process.env.PREVIEW_SHA);
    assert.equal(deploymentCalls[0].environment, 'preview-pr-21');
    assert.equal(deploymentCalls[1].state, 'success');
    assert.equal(deploymentCalls[1].environment_url, 'https://pr21.button.men');
    assert.equal(previewExpired({ created_at: new Date().toISOString() }, { state: 'success' }), false);
    process.env.GITHUB_REF = 'refs/heads/untrusted';
    await assert.rejects(run('manual-deploy', event), /dispatched from main/);
    assert.equal(deploymentCalls.length, 2);
  } finally {
    process.chdir(cwd);
    await rm(directory, { recursive: true, force: true });
  }
});

test('manual dispatch defaults to teardown and deploy uses trusted main workflow with pinned checkout', () => {
  const workflow = read('.github/workflows/preview.yml');
  assert.match(workflow, /default: teardown/);
  const manual = workflow.split('  manual_deploy:')[1].split('  manual_teardown:')[0];
  assert.match(manual, /github.ref == 'refs\/heads\/main' && inputs.operation == 'deploy'/);
  assert.match(manual, /environment: preview/);
  assert.match(manual, /repository: \$\{\{ github.repository \}\}/);
  assert.match(manual, /ref: \$\{\{ steps.resolve.outputs.sha \}\}/);
  assert.ok(manual.indexOf('run: npm ci') < manual.indexOf('path: pr-source'));
  assert.ok(manual.indexOf('run: node scripts/preview.js resolve') < manual.indexOf('path: pr-source'));
  assert.match(workflow, /github.ref == 'refs\/heads\/main' && inputs.operation == 'teardown'/);
});

function automaticEvent() {
  process.env.GITHUB_EVENT_NAME = 'workflow_run';
  process.env.GITHUB_REF = 'refs/heads/main';
  return { workflow_run: {
    event: 'pull_request', conclusion: 'success',
    head_repository: { full_name: process.env.GITHUB_REPOSITORY },
    head_branch: 'feature', head_sha: 'a'.repeat(40),
    pull_requests: [{ number: 21, base: { ref: 'main' }, head: { sha: 'a'.repeat(40) } }],
  } };
}

test('automatic signal resolves eligible current head and close teardown, rejecting stale and fork signals', async () => {
  const event = automaticEvent();
  let pull = eligiblePullRequest();
  globalThis.fetch = async (url) => {
    assert.equal(new URL(url).pathname, '/repos/danlangford/button.men/pulls/21');
    return githubResponse(pull);
  };
  assert.deepEqual(await resolveAutomaticPreview(event), { prNumber: 21, sha: pull.head.sha, operation: 'deploy' });
  pull = { ...pull, state: 'closed' };
  assert.deepEqual(await resolveAutomaticPreview(event), { prNumber: 21, sha: pull.head.sha, operation: 'teardown' });
  pull = { ...eligiblePullRequest(), head: { ...pull.head, sha: 'b'.repeat(40) } };
  assert.equal(await resolveAutomaticPreview(event), undefined);
  pull = { ...eligiblePullRequest(), base: { ...pull.base, ref: 'other' } };
  assert.equal(await resolveAutomaticPreview(event), undefined);
  event.workflow_run.head_repository.full_name = 'outsider/fork';
  globalThis.fetch = async () => assert.fail('Fork signal must not access API');
  assert.equal(await resolveAutomaticPreview(event), undefined);
});

test('automatic fallback uses exact head branch and commit, rejects ambiguous association', async () => {
  const event = automaticEvent();
  event.workflow_run.pull_requests = [];
  let pulls = [eligiblePullRequest()];
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('head'), 'danlangford:feature');
    assert.equal(parsed.searchParams.get('base'), 'main');
    return githubResponse(pulls);
  };
  assert.deepEqual(await resolveAutomaticPreview(event), { prNumber: 21, sha: 'a'.repeat(40), operation: 'deploy' });
  pulls.push({ ...eligiblePullRequest(), number: 22, state: 'closed' });
  assert.equal(await resolveAutomaticPreview(event), undefined);
});

test('automatic synchronization skips a queued deploy when the pull request changes or closes', async () => {
  const event = automaticEvent();
  Object.assign(process.env, {
    PREVIEW_PULL_NUMBER: '21', PREVIEW_SHA: 'a'.repeat(40), PREVIEW_OPERATION: 'deploy',
  });
  globalThis.fetch = async (url) => {
    assert.equal(new URL(url).pathname, '/repos/danlangford/button.men/pulls/21');
    return githubResponse({ ...eligiblePullRequest(), state: 'closed' });
  };
  await run('sync-automatic', event);
});

test('automatic synchronization deploys only the verified head and tears it down upon closure', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'automatic-preview-test-'));
  const cwd = process.cwd();
  try {
    process.chdir(directory);
    const bin = path.join(directory, 'node_modules', '.bin');
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, 'wrangler'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const event = automaticEvent();
    Object.assign(process.env, {
      GITHUB_OUTPUT: path.join(directory, 'outputs'), PREVIEW_PULL_NUMBER: '21',
      PREVIEW_SHA: 'a'.repeat(40), PREVIEW_OPERATION: 'deploy',
    });
    let state = 'open';
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      const parsed = new URL(url);
      const method = init.method || 'GET';
      if (parsed.pathname.endsWith('/pulls/21')) return githubResponse({ ...eligiblePullRequest(), state });
      calls.push({ path: parsed.pathname, method, body: init.body && JSON.parse(init.body) });
      if (parsed.pathname.endsWith('/workers/routes')) return response([]);
      if (parsed.pathname.endsWith('/workers/scripts/button-men-pr-21')) return response({});
      if (parsed.pathname.endsWith('/deployments')) {
        return githubResponse(method === 'POST' ? { id: 42 } : [{ id: 42 }]);
      }
      if (parsed.pathname.endsWith('/deployments/42/statuses')) {
        return githubResponse(method === 'POST' ? { id: 43 } : [{ state: 'success' }]);
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    await run('resolve-automatic', event);
    assert.equal(await readFile(process.env.GITHUB_OUTPUT, 'utf8'),
      `pull_number=21\nsha=${'a'.repeat(40)}\noperation=deploy\n`);
    await run('sync-automatic', event);
    const deployed = calls.find((call) => call.path.endsWith('/deployments') && call.method === 'POST');
    assert.equal(deployed.body.ref, 'a'.repeat(40));
    assert.equal(deployed.body.environment, 'preview-pr-21');

    state = 'closed';
    const count = calls.length;
    await run('sync-automatic', event);
    assert.equal(calls.length, count); // stale deploy cannot change a closed PR
    process.env.PREVIEW_OPERATION = 'teardown';
    await run('sync-automatic', event);
    assert.ok(calls.some((call) => call.path.endsWith('/workers/scripts/button-men-pr-21') && call.method === 'DELETE'));
    assert.ok(calls.some((call) => call.body?.state === 'inactive'));
  } finally {
    process.chdir(cwd);
    await rm(directory, { recursive: true, force: true });
  }
});
