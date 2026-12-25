import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import yaml from 'js-yaml';

const workflow = name => yaml.load(readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8'));
const ci = workflow('ci');

test('pushes and PRs run the test suite and propagate failures', () => {
  assert.deepEqual(ci.on, { push: null, pull_request: null });
  const job = ci.jobs.tests;
  assert.ok(!job['continue-on-error'] && !job.if);
  const commands = job.steps.filter(step => !step.if && !step['continue-on-error']).map(step => step.run);
  assert.ok(commands.includes('npm ci'));
  assert.ok(commands.indexOf('npm run test:run') > commands.indexOf('npm ci'));
});

test('only a tested main push can trigger production', () => {
  const deploy = workflow('deploy');
  assert.deepEqual(deploy.on, { workflow_call: null });
  assert.equal(ci.jobs.production.needs, 'tests');
  assert.equal(ci.jobs.production.uses, './.github/workflows/deploy.yml');
  assert.equal(ci.jobs.production.if, "github.event_name == 'push' && github.ref == 'refs/heads/main'");
  const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(vercel.git.deploymentEnabled.main, false);
});
