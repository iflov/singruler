import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../../..');

type Call = { args: string[]; input?: string };

describe('deploy-k8s queue safety with fake kubectl', () => {
  let fixture: string;
  let bin: string;
  let logPath: string;

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'srt1-deploy-'));
    bin = join(fixture, 'bin');
    logPath = join(fixture, 'calls.jsonl');
    mkdirSync(bin);
    mkdirSync(join(fixture, 'scripts'));
    mkdirSync(join(fixture, 'infra/k8s/api'), { recursive: true });
    mkdirSync(join(fixture, 'infra/k8s/observability/prometheus'), { recursive: true });
    for (const file of [
      'scripts/deploy-k8s.sh',
      'infra/k8s/api/configmap.yaml',
      'infra/k8s/observability/prometheus/configmap.yaml',
    ]) {
      copyFileSync(join(root, file), join(fixture, file));
    }

    // Only explicitly named local utilities are on PATH. No real kubectl can resolve.
    for (const tool of ['dirname', 'sed', 'grep', 'sha256sum', 'shasum']) {
      const path = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
      if (path.status === 0) symlinkSync(path.stdout.trim(), join(bin, tool));
    }
    writeFileSync(
      join(bin, 'kubectl'),
      `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const isApply = args[0] === 'apply' && args[2] === '-';
const input = isApply ? fs.readFileSync(0, 'utf8') : undefined;
fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({ args, input }) + '\\n');
if (args[0] === 'kustomize') {
  console.log('# fixture ' + args[1]);
} else if (args[0] === 'exec') {
  const key = args.at(-1);
  const lengths = JSON.parse(process.env.LENGTHS || '{}');
  if (key in lengths && lengths[key] === 'FAIL') process.exit(1);
  console.log(lengths[key] ?? '0');
} else if (args[0] === 'get' && args[1] === 'configmap') {
  if (process.env.LIVE_CONFIG === 'FAIL') process.exit(1);
  process.stdout.write(process.env.LIVE_CONFIG ?? '');
} else if (args[0] === 'create') {
  process.stdout.write(process.env.DESIRED_CONFIG ?? 'analysis:jobs|feedback:jobs|0|');
} else if (args[0] === 'get' && args[1] === 'deployment') {
  if (process.env.REPLICAS === 'FAIL') process.exit(1);
  process.stdout.write(process.env.REPLICAS ?? '1');
} else if (args[0] === 'get' && args[1] === 'pods') {
  if (process.env.PODS === 'FAIL') process.exit(1);
  process.stdout.write(process.env.PODS ?? '');
}
`,
      { mode: 0o700 },
    );
  });

  afterEach(() => {
    rmSync(fixture, { recursive: true, force: true });
  });

  function deploy(overrides: Record<string, string> = {}) {
    const env = {
      PATH: bin,
      CALL_LOG: logPath,
      GCP_PROJECT_ID: 'test-project',
      DEPLOY_TAG: 'test-sha',
      API_DOMAIN: 'api.example.test',
      WEB_ORIGIN: 'https://web.example.test',
      AUDIO_BUCKET_NAME: 'test-bucket',
      ...overrides,
    };
    writeFileSync(logPath, '');
    expect(
      execFileSync('/bin/sh', ['-c', 'command -v kubectl'], { env, encoding: 'utf8' }).trim(),
    ).toBe(join(bin, 'kubectl'));
    const result = spawnSync('/bin/sh', [join(fixture, 'scripts/deploy-k8s.sh')], {
      env,
      encoding: 'utf8',
      timeout: 20_000,
    });
    const calls = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Call);
    return { ...result, calls };
  }

  function appApply(calls: Call[]) {
    return calls.filter(
      (call) =>
        call.args[0] === 'apply' &&
        /# fixture .*\/infra\/k8s\/(api|worker-audio|worker-rag)\s/.test(call.input ?? ''),
    );
  }

  it.each([
    { 'analysis:jobs': 'FAIL' },
    { 'analysis:jobs': 'WRONGTYPE Operation against a key holding the wrong kind of value' },
    { 'feedback:jobs': '5000' },
    { 'analysis:jobs': '999999999999999999999' },
  ])('stops before applying API or workers for unsafe lengths %j', (lengths) => {
    const result = deploy({ LENGTHS: JSON.stringify(lengths) });
    expect(result.status).not.toBe(0);
    expect(appApply(result.calls)).toEqual([]);
  });

  it.each(['{"analysis:jobs":"4999","feedback:jobs":"42"}', '{}'])(
    'checks XLEN after redis rollout and completes safe deployment %s',
    (lengths) => {
      const result = deploy({ LENGTHS: lengths });
      expect(result.status).toBe(0);
      const redisRollout = result.calls.findIndex(
        ({ args }) => args.includes('deployment/redis-queue') && args[0] === 'rollout',
      );
      const xlen = result.calls.filter(({ args }) => args.includes('XLEN'));
      expect(xlen.map(({ args }) => args.at(-1))).toEqual(['analysis:jobs', 'feedback:jobs']);
      expect(result.calls.indexOf(xlen[0])).toBeGreaterThan(redisRollout);
      const applies = appApply(result.calls);
      expect(applies).toHaveLength(3);
      const apiRollout = result.calls.findIndex(
        ({ args }) => args[0] === 'rollout' && args.includes('deployment/api'),
      );
      expect(apiRollout).toBeGreaterThan(result.calls.indexOf(applies[0]));
      expect(apiRollout).toBeLessThan(result.calls.indexOf(applies[1]));
    },
  );

  it('checks existing and target configured Redis stream keys', () => {
    const result = deploy({
      LIVE_CONFIG: 'custom-analysis|custom-feedback|2|old:',
      DESIRED_CONFIG: 'next-analysis|next-feedback|3|new:',
      LENGTHS: '{"old:custom-feedback":"5000"}',
    });
    expect(result.status).not.toBe(0);
    expect(
      result.calls.some(
        ({ args }) =>
          args.includes('XLEN') && args.includes('old:custom-feedback') && args.includes('2'),
      ),
    ).toBe(true);
    expect(appApply(result.calls)).toEqual([]);
    const safe = deploy({
      LIVE_CONFIG: 'custom-analysis|custom-feedback|2|old:',
      DESIRED_CONFIG: 'next-analysis|next-feedback|3|new:',
    });
    expect(safe.status).toBe(0);
    expect(
      safe.calls.filter(({ args }) => args.includes('XLEN')).map(({ args }) => args.at(-1)),
    ).toEqual([
      'old:custom-analysis',
      'old:custom-feedback',
      'new:next-analysis',
      'new:next-feedback',
    ]);
  });

  it.each([
    { REPLICAS: '0', PODS: '', expected: true },
    { REPLICAS: '1', PODS: '', expected: false },
    { REPLICAS: '0', PODS: 'pod/api-terminating', expected: false },
    { REPLICAS: 'FAIL', PODS: '', expected: false },
    { REPLICAS: '0', PODS: 'FAIL', expected: false },
  ])('allows high length only after checking stopped producers %j', ({ expected, ...state }) => {
    const result = deploy({
      LENGTHS: '{"analysis:jobs":"6000"}',
      QUEUE_PRODUCERS_STOPPED: 'true',
      ...state,
    });
    expect(result.status === 0).toBe(expected);
    expect(appApply(result.calls)).toHaveLength(expected ? 3 : 0);
    if (expected) {
      expect(
        result.calls.some(
          ({ args }) => args[0] === 'get' && args.includes('deployment') && args.includes('api'),
        ),
      ).toBe(true);
      expect(
        result.calls.some(
          ({ args }) => args[0] === 'get' && args.includes('pods') && args.includes('app=api'),
        ),
      ).toBe(true);
    }
  });

  it('checks XLEN even with the stopped-producers flag', () => {
    const result = deploy({
      LENGTHS: '{"analysis:jobs":"FAIL"}',
      QUEUE_PRODUCERS_STOPPED: 'true',
      REPLICAS: '0',
    });
    expect(result.status).not.toBe(0);
    expect(appApply(result.calls)).toEqual([]);
  });

  it('patches the Prometheus pod template with a stable manifest checksum and waits for rollout', () => {
    function annotation() {
      const result = deploy();
      expect(result.status).toBe(0);
      const patch = result.calls.find(({ args }) => args[0] === 'patch');
      expect(patch?.args).toEqual(
        expect.arrayContaining(['deployment', 'prometheus', '-n', 'observability']),
      );
      const payload = JSON.parse(patch!.args[patch!.args.indexOf('-p') + 1]);
      const checksum =
        payload.spec.template.metadata.annotations['singruler.io/prometheus-config-checksum'];
      expect(checksum).toBe(
        createHash('sha256')
          .update(readFileSync(join(fixture, 'infra/k8s/observability/prometheus/configmap.yaml')))
          .digest('hex'),
      );
      const rollout = result.calls.findIndex(
        ({ args }) =>
          args[0] === 'rollout' &&
          args.includes('deployment/prometheus') &&
          args.includes('observability'),
      );
      expect(rollout).toBeGreaterThan(result.calls.indexOf(patch!));
      return checksum as string;
    }
    const first = annotation();
    expect(annotation()).toBe(first);
    appendFileSync(
      join(fixture, 'infra/k8s/observability/prometheus/configmap.yaml'),
      '\n# new contents\n',
    );
    expect(annotation()).not.toBe(first);
  });
});
