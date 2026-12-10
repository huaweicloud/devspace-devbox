/**
 * Copyright (c) Huawei Technologies Co., Ltd. 2026-2027. All rights reserved.
 */

import type { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { DevBox } from '../src/client.js';
import { ConflictError, ProtocolError } from '../src/errors.js';
import { parseConnection, parseSandboxInfo, SandboxState } from '../src/models.js';
import { connectBody, mockAgent, sandboxResponse } from './helpers.js';

describe('sandboxes', () => {
  let agent: MockAgent | undefined;
  afterEach(async () => {
    await agent?.close();
    agent = undefined;
  });

  it.each([true, false])('serializes public traffic %s and pause memory', async (publicTraffic) => {
    agent = mockAgent();
    const pool = agent.get('https://manager.example.test');
    pool.intercept({ path: '/sandboxes', method: 'POST' }).reply(({ body }) => {
      expect(JSON.parse(String(body)).network).toEqual({ allowPublicTraffic: publicTraffic });
      return { statusCode: 201, data: sandboxResponse };
    });
    for (const expected of ['{"memory":true}', '{"memory":false}']) {
      pool.intercept({ path: '/sandboxes/sbx-1/pause', method: 'POST' }).reply(({ body }) => {
        expect(String(body)).toBe(expected);
        return { statusCode: 204 };
      });
    }
    pool.intercept({ path: '/sandboxes/sbx-1/pause', method: 'POST' }).reply(({ body }) => {
      // Omitted memory must not send the field, so the server default applies.
      expect(body ?? '').toEqual('');
      return { statusCode: 204 };
    });
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    try {
      const sandbox = await client.sandboxes.create('default', {
        network: { allowPublicTraffic: publicTraffic },
      });
      await sandbox.pause({ memory: true });
      await sandbox.pause({ memory: false });
      await sandbox.pause();
      agent.assertNoPendingInterceptors();
    } finally {
      await client.close();
    }
  });

  it('rejects a non-boolean pause memory', async () => {
    agent = mockAgent();
    agent
      .get('https://manager.example.test')
      .intercept({ path: '/sandboxes', method: 'POST' })
      .reply(201, sandboxResponse);
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create();
    await expect(sandbox.pause({ memory: 'filesystem' as unknown as boolean })).rejects.toThrow(
      'memory must be a boolean',
    );
    await client.close();
  });

  it('sends memory on resume and connect only when provided', async () => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager.intercept({ path: '/sandboxes', method: 'POST' }).reply(201, sandboxResponse);
    for (const expected of ['{"timeout":300,"memory":false}', '{"timeout":300}']) {
      manager.intercept({ path: '/sandboxes/sbx-1/resume', method: 'POST' }).reply(({ body }) => {
        expect(String(body)).toBe(expected);
        return { statusCode: 201, data: sandboxResponse };
      });
    }
    for (const expected of ['{"timeout":300,"memory":false}', '{"timeout":300}']) {
      manager.intercept({ path: '/sandboxes/sbx-1/connect', method: 'POST' }).reply(({ body }) => {
        expect(String(body)).toBe(expected);
        return { statusCode: 200, data: sandboxResponse };
      });
    }
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create();
    await sandbox.resume({ memory: false });
    await sandbox.resume();
    await client.sandboxes.connect('sbx-1', { memory: false });
    await client.sandboxes.connect('sbx-1');
    agent.assertNoPendingInterceptors();
    await client.close();
  });

  it('exposes memory_snapshot_required as the conflict code', async () => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager.intercept({ path: '/sandboxes', method: 'POST' }).reply(201, sandboxResponse);
    manager.intercept({ path: '/sandboxes/sbx-1/resume', method: 'POST' }).reply(409, {
      error: 'memory_snapshot_required',
      message: 'snapshot has no memory',
    });
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create();
    const error = await sandbox.resume({ memory: true }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).code).toBe('memory_snapshot_required');
    await client.close();
  });

  it('pauses and resumes with fresh runtime credentials', async () => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager.intercept({ path: '/sandboxes', method: 'POST' }).reply(201, sandboxResponse);
    manager.intercept({ path: '/sandboxes/sbx-1/pause', method: 'POST' }).reply(204);
    manager.intercept({ path: '/sandboxes/sbx-1/resume', method: 'POST' }).reply(({ body }) => {
      expect(JSON.parse(String(body))).toEqual({ timeout: 600 });
      return { statusCode: 201, data: { ...sandboxResponse, connectToken: 'new-token' } };
    });
    const runtime = agent.get('https://runtime.example.test');
    for (const token of ['connect-token', 'new-token']) {
      runtime
        .intercept({
          path: '/files?path=%2Ftmp%2Fproof',
          method: 'GET',
          headers: { cookie: `relay_token=${token}` },
        })
        .reply(200, 'proof');
    }
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create();
    try {
      expect(await sandbox.files.read('/tmp/proof')).toBe('proof');
      await sandbox.pause();
      expect(sandbox.info.state).toBe(SandboxState.Paused);
      await expect(sandbox.files.read('/tmp/proof')).rejects.toThrow('sandbox is paused');
      expect(await sandbox.resume({ timeout: 600 })).toBe(sandbox);
      expect(sandbox.info.state).toBe(SandboxState.Running);
      expect(await sandbox.files.read('/tmp/proof')).toBe('proof');
      agent.assertNoPendingInterceptors();
    } finally {
      await sandbox.close();
      await client.close();
    }
  });

  it.each(['', 'bad; other=value', 'bad\r\nX-Test: value', 'bad\n'])(
    'rejects missing or unsafe connect tokens',
    async (connectToken) => {
      agent = mockAgent();
      agent
        .get('https://manager.example.test')
        .intercept({ path: '/sandboxes', method: 'POST' })
        .reply(201, { ...sandboxResponse, connectToken, envdAccessToken: 'obsolete-token' });
      const client = new DevBox({
        apiKey: 'key',
        apiUrl: 'https://manager.example.test',
        dispatcher: agent,
      });
      const sandbox = await client.sandboxes.create();
      try {
        await expect(sandbox.files.read('/tmp/proof')).rejects.toBeInstanceOf(ProtocolError);
      } finally {
        await sandbox.close();
        await client.close();
      }
    },
  );

  it('uses the relay cookie for files and streamed commands', async () => {
    agent = mockAgent();
    agent
      .get('https://manager.example.test')
      .intercept({ path: '/sandboxes', method: 'POST' })
      .reply(201, sandboxResponse);
    const pool = agent.get('https://runtime.example.test');
    const headers = { cookie: 'relay_token=connect-token', 'e2b-sandbox-id': 'sbx-1' };
    pool
      .intercept({ path: '/files?path=%2Ftmp%2Fproof', method: 'GET', headers })
      .reply(200, 'proof');
    pool
      .intercept({ path: '/process.Process/Start', method: 'POST', headers })
      .reply(
        200,
        connectBody(
          { value: { event: { start: { pid: 7 } } } },
          { value: { event: { end: { exitCode: 0 } } } },
          { value: {}, trailer: true },
        ),
        { headers: { 'Content-Type': 'application/connect+json' } },
      );
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create();
    try {
      expect(await sandbox.files.read('/tmp/proof')).toBe('proof');
      expect((await sandbox.commands.run('true')).exitCode).toBe(0);
      agent.assertNoPendingInterceptors();
    } finally {
      await sandbox.close();
      await client.close();
    }
  });

  it('refreshes an expiring connect token before opening the gateway', async () => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager.intercept({ path: '/sandboxes', method: 'POST' }).reply(201, {
      ...sandboxResponse,
      connectToken: 'old-token',
      tokenExpiration: 1,
    });
    manager.intercept({ path: '/sandboxes/sbx-1/connect', method: 'POST' }).reply(200, {
      ...sandboxResponse,
      connectToken: 'new-token',
      tokenExpiration: 4_000_000_000,
    });
    agent
      .get('https://runtime.example.test')
      .intercept({
        path: '/files?path=%2Ftmp%2Fproof',
        method: 'GET',
        headers: { cookie: 'relay_token=new-token', 'e2b-sandbox-id': 'sbx-1' },
      })
      .reply(200, 'proof');

    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create();
    try {
      expect(await sandbox.files.read('/tmp/proof')).toBe('proof');
      agent.assertNoPendingInterceptors();
    } finally {
      await sandbox.close();
      await client.close();
    }
  });

  it('updates the connect token from gateway response headers', async () => {
    agent = mockAgent();
    agent
      .get('https://manager.example.test')
      .intercept({ path: '/sandboxes', method: 'POST' })
      .reply(201, {
        ...sandboxResponse,
        connectToken: 'old-token',
        envdAccessToken: 'old-token',
      });
    const runtime = agent.get('https://runtime.example.test');
    runtime
      .intercept({
        path: '/files?path=%2Ftmp%2Fproof',
        method: 'GET',
        headers: {
          cookie: 'relay_token=old-token',
          'e2b-sandbox-id': 'sbx-1',
          'x-access-token': 'old-token',
        },
      })
      .reply(200, 'proof', {
        headers: {
          'X-Devbox-Connect-Token-Refreshed': 'new-token',
          'X-Devbox-Connect-Token-Expiration': '4000000000',
        },
      });
    runtime
      .intercept({
        path: '/files?path=%2Ftmp%2Fproof',
        method: 'GET',
        headers: {
          cookie: 'relay_token=new-token',
          'e2b-sandbox-id': 'sbx-1',
          'x-access-token': 'new-token',
        },
      })
      .reply(200, 'proof');

    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create();
    try {
      expect(await sandbox.files.read('/tmp/proof')).toBe('proof');
      expect(await sandbox.files.read('/tmp/proof')).toBe('proof');
      agent.assertNoPendingInterceptors();
    } finally {
      await sandbox.close();
      await client.close();
    }
  });

  it('parses the manager tunnel connection contract', () => {
    expect(parseConnection(sandboxResponse, 'sbx-1')).toEqual({
      sandboxId: 'sbx-1',
      domain: 'https://runtime.example.test',
      tunnelId: 'aaaadysa',
      connectToken: 'connect-token',
      tokenExpiration: 4_000_000_000,
    });
  });

  it('does not infer token expiration from tunnel expiration', () => {
    const connection = parseConnection({ tunnelExpiration: 1_788_946_515 }, 'sbx-1');
    expect(connection.connectToken).toBe('');
    expect(connection.tokenExpiration).toBeUndefined();
  });

  it('creates a sandbox using the manager wire contract', async () => {
    agent = mockAgent();
    const pool = agent.get('https://manager.example.test');
    pool
      .intercept({
        path: '/sandboxes',
        method: 'POST',
        headers: { 'X-API-Key': 'devbridge_test' },
      })
      .reply(({ body }) => {
        const request = JSON.parse(String(body));
        expect(request).toMatchObject({
          templateID: 'default',
          timeout: 600,
          envVars: { MODE: 'test' },
        });
        expect(request).not.toHaveProperty('network');
        expect(request).not.toHaveProperty('allow_internet_access');
        return { statusCode: 200, data: sandboxResponse };
      });

    const client = new DevBox({
      apiKey: 'devbridge_test',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create('default', {
      timeout: 600,
      envs: { MODE: 'test' },
    });

    expect(sandbox.sandboxId).toBe('sbx-1');
    expect(sandbox.info.state).toBe(SandboxState.Running);
    await client.close();
  });

  it('serializes auto-resume lifecycle and lets paused traffic reach the gateway', async () => {
    agent = mockAgent();
    const manager = agent.get('https://manager.example.test');
    manager.intercept({ path: '/sandboxes', method: 'POST' }).reply(({ body }) => {
      expect(JSON.parse(String(body))).toMatchObject({
        lifecycle: { onTimeout: 'pause', autoResume: true },
      });
      return {
        statusCode: 201,
        data: {
          ...sandboxResponse,
          state: 'paused',
          lifecycle: { onTimeout: 'pause', autoResume: true },
        },
      };
    });
    agent
      .get('https://runtime.example.test')
      .intercept({ path: '/files?path=%2Ftmp%2Fproof', method: 'GET' })
      .reply(200, 'proof');
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create('default', {
      lifecycle: { onTimeout: 'pause', autoResume: true },
    });
    expect(await sandbox.files.read('/tmp/proof')).toBe('proof');
    agent.assertNoPendingInterceptors();
    await sandbox.close();
    await client.close();
  });

  it('rejects auto-resume without pause', async () => {
    agent = mockAgent();
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    await expect(
      client.sandboxes.create('default', {
        lifecycle: { onTimeout: 'kill', autoResume: true },
      }),
    ).rejects.toThrow('requires');
    await client.close();
  });

  it('serializes filesystem snapshots and validates combinations', async () => {
    agent = mockAgent();
    const pool = agent.get('https://manager.example.test');
    pool.intercept({ path: '/sandboxes', method: 'POST' }).reply(({ body }) => {
      expect(JSON.parse(String(body)).lifecycle).toEqual({
        onTimeout: 'pause',
        autoResume: false,
        snapshot: 'filesystem',
      });
      return { statusCode: 201, data: sandboxResponse };
    });
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    await client.sandboxes.create('default', {
      lifecycle: { onTimeout: 'pause', snapshot: 'filesystem' },
    });
    await expect(
      client.sandboxes.create('default', {
        lifecycle: { onTimeout: 'pause', autoResume: true, snapshot: 'filesystem' },
      }),
    ).rejects.toThrow('auto_resume_requires_memory_snapshot');
    await expect(
      client.sandboxes.create('default', {
        lifecycle: { onTimeout: 'kill', snapshot: 'filesystem' },
      }),
    ).rejects.toThrow("snapshot requires onTimeout='pause'");
    agent.assertNoPendingInterceptors();
    await client.close();
  });

  it('defaults a missing snapshot to memory for old servers', () => {
    const info = parseSandboxInfo({
      sandboxId: 'sbx-1',
      templateId: 'default',
      state: 'paused',
      lifecycle: { onTimeout: 'pause', autoResume: true },
    });
    expect(info.lifecycle?.snapshot).toBe('memory');

    const filesystem = parseSandboxInfo({
      sandboxId: 'sbx-1',
      templateId: 'default',
      state: 'paused',
      lifecycle: { onTimeout: 'pause', autoResume: false, snapshot: 'filesystem' },
    });
    expect(filesystem.lifecycle?.snapshot).toBe('filesystem');
  });

  it('connects to a sandbox with explicit options', async () => {
    agent = mockAgent();
    const pool = agent.get('https://manager.example.test');
    pool.intercept({ path: '/sandboxes/sbx-1/connect', method: 'POST' }).reply(({ body }) => {
      expect(JSON.parse(String(body))).toEqual({ timeout: 600 });
      return { statusCode: 200, data: sandboxResponse };
    });

    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.connect('sbx-1', { timeout: 600 });

    expect(sandbox.sandboxId).toBe('sbx-1');
    await client.close();
  });

  it('supports lifecycle timeouts up to 24 hours', async () => {
    agent = mockAgent();
    const pool = agent.get('https://manager.example.test');
    pool.intercept({ path: '/sandboxes', method: 'POST' }).reply(201, sandboxResponse);
    pool.intercept({ path: '/sandboxes/sbx-1/timeout', method: 'POST' }).reply(({ body }) => {
      expect(JSON.parse(String(body))).toEqual({ timeout: 7200 });
      return { statusCode: 204, data: '' };
    });
    pool.intercept({ path: '/sandboxes/sbx-1/refreshes', method: 'POST' }).reply(({ body }) => {
      expect(JSON.parse(String(body))).toEqual({ duration: 86400 });
      return { statusCode: 204, data: '' };
    });
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    const sandbox = await client.sandboxes.create();
    await sandbox.setTimeout(7200);
    await sandbox.refresh(86400);
    await expect(sandbox.setTimeout(90000)).rejects.toThrow('86400');
    agent.assertNoPendingInterceptors();
    await client.close();
  });

  it.each(['already_killed', 'another_conflict'])('handles kill conflict %s', async (code) => {
    agent = mockAgent();
    const pool = agent.get('https://manager.example.test');
    pool.intercept({ path: '/sandboxes', method: 'POST' }).reply(201, sandboxResponse);
    pool
      .intercept({ path: '/sandboxes/sbx-1', method: 'DELETE' })
      .reply(409, { error: code, message: 'conflict' });
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    try {
      const sandbox = await client.sandboxes.create();
      if (code === 'already_killed') {
        await expect(sandbox.kill()).resolves.toBe(false);
        expect(sandbox.info.state).toBe(SandboxState.Stopped);
      } else {
        await expect(sandbox.kill()).rejects.toBeInstanceOf(ConflictError);
      }
    } finally {
      await client.close();
    }
  });

  it('parses pagination headers', async () => {
    agent = mockAgent();
    agent
      .get('https://manager.example.test')
      .intercept({ path: '/sandboxes?limit=10', method: 'GET' })
      .reply(200, [sandboxResponse], {
        headers: { 'X-Next-Token': 'next', 'X-Total-Running': '1' },
      });
    const client = new DevBox({
      apiKey: 'key',
      apiUrl: 'https://manager.example.test',
      dispatcher: agent,
    });
    await expect(client.sandboxes.list({ limit: 10 })).resolves.toMatchObject({
      items: [{ sandboxId: 'sbx-1' }],
      nextToken: 'next',
      total: 1,
    });
    await client.close();
  });
});
