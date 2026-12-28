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

test('scheduled cleanup selects stale active previews but not fresh or already inactive ones', async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/pulls')) {
      return githubResponse([{ number: 21 }, { number: 22 }, { number: 23 }]);
    }
    if (parsed.pathname.endsWith('/deployments')) {
      const prNumber = Number(parsed.searchParams.get('environment').slice('preview-pr-'.length));
      const createdAt = prNumber === 22 ? '2026-09-25T00:00:00Z' : '2026-09-10T00:00:00Z';
      return githubResponse([{ id: prNumber, created_at: createdAt }]);
    }
    if (parsed.pathname.endsWith('/statuses')) {
      const prNumber = Number(parsed.pathname.split('/').at(-2));
      return githubResponse([{ state: prNumber === 23 ? 'inactive' : 'success' }]);
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  assert.deepEqual(await findExpiredPreviewNumbers(Date.parse('2026-09-30T00:00:00Z')), [21]);
});

test('scheduled cleanup rechecks deployment freshness before removing a preview', async () => {
  globalThis.fetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/deployments')) {
      return githubResponse([{ id: 123, created_at: '2026-09-29T00:00:00Z' }]);
    }
    if (parsed.pathname.endsWith('/statuses')) return githubResponse([{ state: 'success' }]);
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

test('preview workflow uses pull_request_target and does not run PR scripts or Wrangler config', () => {
  const workflow = read('.github/workflows/preview.yml');
  assert.match(workflow, /pull_request_target:/);
  assert.match(workflow, /types: \[opened, reopened, synchronize, closed\]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s+pull_request:/m);
  const deployCondition = 'github.event.action != \'closed\' && github.event.pull_request.head.repo.full_name == github.repository';
  assert.equal(workflow.split(deployCondition).length - 1, 4);
  assert.match(workflow, /name: Remove closed PR preview\n\s+if: github\.event\.action == 'closed'\n/);
  assert.ok(workflow.indexOf('run: npm ci') < workflow.indexOf('path: pr-source'));
  assert.match(workflow, /path: pr-source/);
  assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(workflow, /run: node scripts\/build-specs\.js pr-source\/openspec\/specs pr-source\/public\/specs\/specifications\.json/);
  assert.ok(workflow.indexOf('path: pr-source') < workflow.indexOf('name: Build preview specifications'));
  assert.ok(workflow.indexOf('name: Build preview specifications') < workflow.indexOf('run: node scripts/preview.js deploy'));
  assert.doesNotMatch(workflow, /npm (?:install|run)|wrangler\.jsonc/);
  const checkoutSteps = workflow.slice(workflow.indexOf('path: pr-source'), workflow.indexOf('run: node scripts/preview.js deploy'));
  assert.doesNotMatch(checkoutSteps, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(workflow, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
  assert.match(read('scripts/preview.js'), /routes: \[\{ pattern: preview\.route, zone_name: PREVIEW_DOMAIN \}\]/);
});

function eligiblePullRequest() {
  return {
    number: 21, state: 'open',
    base: { ref: 'main', repo: { full_name: process.env.GITHUB_REPOSITORY } },
    head: { sha: 'a'.repeat(40), repo: { full_name: process.env.GITHUB_REPOSITORY } },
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
