/**
 * Copyright (c) Huawei Technologies Co., Ltd. 2026-2027. All rights reserved.
 */

import type { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthenticationError, NotFoundError, ServiceUnavailableError } from '../src/errors.js';
import { Transport } from '../src/internal/transport.js';
import type { SandboxContext } from '../src/sandbox/index.js';
import { Sandbox } from '../src/sandbox/index.js';
import { sandboxPayload } from '../src/sandbox/sandboxApi.js';
import { mockAgent, sandboxResponse } from './helpers.js';

const METRICS = [
  {
    timestamp: '2026-12-10T00:00:00Z',
    timestampUnix: 1_765_324_800,
    cpuCount: 2,
    cpuUsedPct: 8.25,
    memTotal: 1_024,
    memUsed: 512,
    memCache: 128,
    diskTotal: 2_048,
    diskUsed: 1_024,
    cpuPossible: 16,
    cpuTarget: 8,
    cpuTargetAttempts: 3,
    cpuWritePendingMs: 1_500,
    envdVersion: '1.2.3',
  },
];

const gatewayHeaders = {
  cookie: 'relay_token=connect-token',
  'e2b-sandbox-id': 'sbx-1',
  'e2b-sandbox-port': '49983',
};

describe('sandbox metrics', () => {
  let agent: MockAgent | undefined;
  afterEach(async () => {
    await agent?.close();
    agent = undefined;
  });

  it('reads points without bounds in one request', async () => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager.intercept({ path: '/sandboxes/sbx-1/metrics', method: 'GET' }).reply(200, METRICS);
    const sandbox = sandboxHandle(agent);

    const points = await sandbox.getMetrics();

    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      timestampUnix: 1_765_324_800,
      cpuUsedPct: 8.25,
      cpuPossible: 16,
      envdVersion: '1.2.3',
    });
    expect(points[0]?.timestamp.toISOString()).toBe('2026-12-10T00:00:00.000Z');
    agent.assertNoPendingInterceptors();
  });

  it('forwards Unix-second bounds in one request', async () => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager
      .intercept({
        path: '/sandboxes/sbx-1/metrics?start=1765324000&end=1765325000',
        method: 'GET',
      })
      .reply(200, METRICS);
    const sandbox = sandboxHandle(agent);

    await sandbox.getMetrics({ start: 1_765_324_000, end: 1_765_325_000 });

    agent.assertNoPendingInterceptors();
  });

  it.each([
    [503, ServiceUnavailableError],
    [401, AuthenticationError],
    [404, NotFoundError],
  ])('maps status %i to the matching error type', async (status, errorType) => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager
      .intercept({ path: '/sandboxes/sbx-1/metrics', method: 'GET' })
      .reply(status, { message: 'manager error' });
    const sandbox = sandboxHandle(agent);

    await expect(sandbox.getMetrics()).rejects.toBeInstanceOf(errorType);
  });

  it.each([[{ start: -1 }], [{ end: -5 }], [{ start: 20, end: 10 }]])(
    'rejects invalid bounds before any request: %o',
    async (options) => {
      agent = mockAgent();
      const sandbox = sandboxHandle(agent);

      await expect(sandbox.getMetrics(options)).rejects.toBeInstanceOf(RangeError);
      agent.assertNoPendingInterceptors();
    },
  );
});

describe('data-plane probe', () => {
  let agent: MockAgent | undefined;
  afterEach(async () => {
    await agent?.close();
    agent = undefined;
  });

  it('classifies a missing sandbox while preserving the error type', async () => {
    agent = mockAgent();
    const runtime = agent.get('https://runtime.example.test');
    runtime.intercept({ path: '/envs', method: 'GET', headers: gatewayHeaders }).reply(404, {
      message: 'not found',
    });
    runtime.intercept({ path: '/health', method: 'GET', headers: gatewayHeaders }).reply(404);
    const sandbox = sandboxHandle(agent);

    const error = await sandbox.envd.getEnvs().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).statusCode).toBe(404);
    expect((error as NotFoundError).message).toContain('沙箱已删除或已停止，重试无用');
    agent.assertNoPendingInterceptors();
  });

  it('classifies a live sandbox as a transient problem', async () => {
    agent = mockAgent();
    const runtime = agent.get('https://runtime.example.test');
    runtime
      .intercept({ path: '/envs', method: 'GET', headers: gatewayHeaders })
      .reply(503, { message: 'unavailable' });
    runtime
      .intercept({ path: '/health', method: 'GET', headers: gatewayHeaders })
      .reply(204, '', { headers: { 'X-Envd-Version': '1.2.3' } });
    const sandbox = sandboxHandle(agent);

    const error = await sandbox.envd.getEnvs().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).statusCode).toBe(503);
    expect((error as ServiceUnavailableError).message).toContain(
      '沙箱存活，瞬时问题（端口或代理）',
    );
    agent.assertNoPendingInterceptors();
  });

  it('classifies an unreachable sandbox and swallows probe failures', async () => {
    agent = mockAgent();
    const runtime = agent.get('https://runtime.example.test');
    runtime
      .intercept({ path: '/envs', method: 'GET', headers: gatewayHeaders })
      .reply(503, { message: 'unavailable' });
    const sandbox = sandboxHandle(agent);

    const error = await sandbox.envd.getEnvs().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).statusCode).toBe(503);
    expect((error as ServiceUnavailableError).message).toContain(
      '沙箱不可达，网络问题或 envd 未就绪',
    );
  });

  it('does not probe control-plane failures', async () => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager
      .intercept({ path: '/sandboxes/sbx-1/metrics', method: 'GET' })
      .reply(503, { message: 'no metrics backend' });
    manager.intercept({ path: '/health', method: 'GET' }).reply(204);
    const sandbox = sandboxHandle(agent);

    const error = await sandbox.getMetrics().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).message).not.toContain('沙箱');
    expect(agent.pendingInterceptors().some((item) => item.path === '/health')).toBe(true);
  });

  it('keeps the original type and status when the probe itself fails', async () => {
    agent = mockAgent();
    const runtime = agent.get('https://runtime.example.test');
    runtime
      .intercept({ path: '/envs', method: 'GET', headers: gatewayHeaders })
      .reply(503, { message: 'unavailable' });
    const sandbox = sandboxHandle(agent);

    const error = await sandbox.envd.getEnvs().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).statusCode).toBe(503);
    expect((error as ServiceUnavailableError).message).toContain(
      '沙箱不可达，网络问题或 envd 未就绪',
    );
  });
});

function sandboxHandle(mock: MockAgent): Sandbox {
  const control = new Transport('https://manager.example.test', {
    dispatcher: mock,
    headers: { 'X-API-Key': 'key' },
  });
  const [info, connection] = sandboxPayload(sandboxResponse);
  const context: SandboxContext = { requestTimeoutMs: 30_000, dispatcher: mock };
  return Sandbox.fromConnection(control, info, connection, context);
}
