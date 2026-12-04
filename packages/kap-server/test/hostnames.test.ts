import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createInstanceRegistry } from '../src/instanceRegistry';
import {
  assertValidAllowedHost,
  createHostCheck,
  formatHostErrorMessage,
  isAllowedHost,
  isHostCheckDisabled,
  isLimitedBroadcastIP,
  isLinkLocalIPv6,
  isMulticastIP,
  isUnspecifiedIP,
  parseAllowedHosts,
  stripPort,
} from '../src/middleware/hostnames';
import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

describe('stripPort', () => {
  it('strips the port from a hostname', () => {
    expect(stripPort('localhost:80')).toBe('localhost');
  });

  it('strips the port from bracketed IPv6', () => {
    expect(stripPort('[::1]:80')).toBe('[::1]');
  });

  it('strips the port from an IPv4 literal', () => {
    expect(stripPort('1.2.3.4:5678')).toBe('1.2.3.4');
  });

  it('lowercases bare hosts', () => {
    expect(stripPort('LOCALHOST')).toBe('localhost');
  });
});

describe('formatHostErrorMessage', () => {
  it('includes the rejected host and allow guidance', () => {
    expect(formatHostErrorMessage('APP.Example.com:443')).toBe(
      "Invalid Host header: app.example.com; allow this host with KIMI_CODE_ALLOWED_HOSTS=app.example.com or 'kimi web --allowed-host app.example.com'.",
    );
  });
});

describe('assertValidAllowedHost', () => {
  it('accepts valid hostnames, suffix wildcards, IPs, and optional ports', () => {
    for (const entry of [
      'dev.example.com',
      'Dev.Example.com.',
      '.Example.COM.',
      'example.com:8080',
      'example.com:0',
      'example.com:00000',
      'example.com:000080',
      'example.com:65535',
      '[::1]:000001',
      '[2001:db8::10]:443',
      '[2001:db8::10]:65535',
      '2001:db8::10',
      '0.0.0.0',
      '[::]:443',
      '::ffff:0.0.0.0',
      '[::ffff:0.0.0.0]:8080',
      'dev_box.example.internal',
      'xn--bcher-kva.example',
      'fe80.example.com',
      '2001:db8::fe80:1',
      '::fe80:1',
      'fec0::1',
      '223.255.255.255',
      '240.0.0.1',
      'fe00::1',
      '::ff02:1',
      '224.example.com',
      'ff02.example.com',
      '::ffff:127.0.0.1',
      '[::ffff:192.168.1.1]:8080',
      '::ffff:223.255.255.255',
      '::ffff:240.0.0.1',
      '::ffff:dfff:ffff',
      '::ffff:f000:1',
      '::fffe:e000:1',
      '2001:db8::ffff:e000:1',
    ]) {
      expect(() => assertValidAllowedHost(entry)).not.toThrow();
    }
  });

  it('identifies IPv6 link-local literals without matching hostnames or non-link-local IPv6', () => {
    for (const address of ['fe80::1', 'FE80::abcd', 'febf:ffff::1', 'fe80::1%eth0']) {
      expect(isLinkLocalIPv6(address)).toBe(true);
    }
    for (const address of [
      '2001:db8::1',
      'fec0::1',
      '::1',
      '::fe80:1',
      'fe80.example.com',
      '192.168.1.1',
      '',
    ]) {
      expect(isLinkLocalIPv6(address)).toBe(false);
    }
  });

  it('rejects unscoped link-local IPv6 allowed hosts that browser URLs cannot reliably open', () => {
    for (const entry of [
      'fe80::1',
      '[fe80::1]',
      '[fe80::1]:8080',
      'FE80::abcd',
      'febf::1',
      'fe80:0:0:0:0:0:0:1',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/link-local IPv6 addresses/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(/link-local IPv6 addresses/);
    }
  });

  it('identifies IPv4, IPv4-mapped IPv6, and IPv6 multicast literals without matching unicast IPs', () => {
    for (const address of [
      '224.0.0.1',
      '239.255.255.255',
      '::ffff:224.0.0.1',
      '::ffff:239.255.255.255',
      '::ffff:e000:1',
      '0:0:0:0:0:FFFF:E000:0001',
      'ff02::1',
      'FF00::abcd',
      'ffff:ffff::1',
      'ff02::1%eth0',
    ]) {
      expect(isMulticastIP(address)).toBe(true);
    }
    for (const address of [
      '223.255.255.255',
      '240.0.0.1',
      '192.168.1.1',
      'fe00::1',
      'fe80::1',
      '::ff02:1',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:192.168.1.1',
      '::ffff:223.255.255.255',
      '::ffff:240.0.0.1',
      '::ffff:dfff:ffff',
      '::ffff:f000:1',
      '::fffe:e000:1',
      '2001:db8::ffff:e000:1',
      '224.example.com',
      'ff02.example.com',
      '',
    ]) {
      expect(isMulticastIP(address)).toBe(false);
    }
  });

  it('rejects multicast allowed hosts that cannot be HTTP server destinations', () => {
    for (const entry of [
      '224.0.0.1',
      '224.0.0.1:8080',
      '239.255.255.255',
      '::ffff:224.0.0.1',
      '[::ffff:224.0.0.1]',
      '[::ffff:224.0.0.1]:8080',
      '::ffff:e000:1',
      '[0:0:0:0:0:ffff:239.255.255.255]:8080',
      'ff02::1',
      '[ff02::1]',
      '[ff02::1]:8080',
      'FF02::abcd',
      'ff00::1',
      'ff05::1:3',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/multicast addresses/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(/multicast addresses/);
    }
  });

  it('identifies unspecified IPv4, IPv6, and IPv4-mapped IPv6 literals', () => {
    for (const address of [
      '0.0.0.0',
      '::',
      '0:0:0:0:0:0:0:0',
      '::ffff:0.0.0.0',
      '::ffff:0:0',
      '0:0:0:0:0:FFFF:0:0',
    ]) {
      expect(isUnspecifiedIP(address)).toBe(true);
    }
    for (const address of [
      '0.0.0.1',
      '127.0.0.1',
      '::1',
      '::1:0:0',
      '::ffff:127.0.0.1',
      '::fffe:0:0',
      '2001:db8::',
      'localhost',
      '',
    ]) {
      expect(isUnspecifiedIP(address)).toBe(false);
    }
  });

  it('identifies limited-broadcast IPv4 and IPv4-mapped IPv6 literals', () => {
    for (const address of [
      '255.255.255.255',
      '::ffff:255.255.255.255',
      '::ffff:ffff:ffff',
      '0:0:0:0:0:FFFF:255.255.255.255',
    ]) {
      expect(isLimitedBroadcastIP(address)).toBe(true);
    }
    for (const address of [
      '255.255.255.254',
      '192.168.1.255',
      '239.255.255.255',
      '::ffff:255.255.255.254',
      '::ffff:ffff:fffe',
      '::ffff:192.168.1.255',
      'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      '255.example.com',
      '',
    ]) {
      expect(isLimitedBroadcastIP(address)).toBe(false);
    }
  });

  it('rejects limited-broadcast allowed hosts that cannot be HTTP server destinations', () => {
    for (const entry of [
      '255.255.255.255',
      '255.255.255.255:8080',
      '::ffff:255.255.255.255',
      '[::ffff:255.255.255.255]',
      '[::ffff:255.255.255.255]:8080',
      '[0:0:0:0:0:ffff:ffff:ffff]:8080',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/limited-broadcast addresses/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(/limited-broadcast addresses/);
    }
  });

  it('rejects asterisk wildcards and points to leading-dot suffix entries', () => {
    for (const entry of [
      '*',
      '*:8080',
      '*.example.com',
      '*.example.com:8080',
      '*.Example.COM.',
      '.*.example.com',
      'dev.*.example.com',
      'foo*bar.example.com',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/asterisk wildcards are not supported/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(
        /asterisk wildcards are not supported/,
      );
    }
    expect(() => assertValidAllowedHost('.example.com')).not.toThrow();
  });

  it('rejects scoped IPv6 zone IDs that browser URLs cannot emit', () => {
    for (const entry of [
      'fe80::1%eth0',
      '[fe80::1%eth0]',
      '[fe80::1%eth0]:8080',
      'fe80::1%25eth0',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(
        /scoped IPv6 addresses with a zone ID/,
      );
      expect(() => createHostCheck({ extra: [entry] })).toThrow(
        /scoped IPv6 addresses with a zone ID/,
      );
    }
  });

  it('rejects out-of-range allowed-host ports before canonicalizing', () => {
    for (const entry of [
      'dev.example.com:65536',
      'dev.example.com.:65536',
      '.example.com:65536',
      'dev.example.com:999999',
      'dev.example.com:00065536',
      '[2001:db8::1]:65536',
      '[2001:db8::1]:999999',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/port must be between 0 and 65535/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(/port must be between 0 and 65535/);
    }
  });

  it('rejects URL-forbidden or non-canonical hostnames instead of silently dropping them', () => {
    for (const entry of [
      'foo|bar.example',
      'foo|bar.example:8080',
      '.foo|bar.example',
      'foo^bar.example',
      'foo<bar.example',
      'foo>bar.example',
      'foo%bar.example',
      '%65xample.com',
      'foo\x00bar.example',
      'foo\x7fbar.example',
      'bücher.example',
      '999.999.999.999',
      '127.1',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/without URL-forbidden characters/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(
        /without URL-forbidden characters/,
      );
    }
  });

  it('rejects repeated trailing dots with or without a port or wildcard prefix', () => {
    for (const entry of [
      'dev.example.com..',
      'dev.example.com...',
      '.example.com..',
      'dev.example.com..:443',
      '..',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/repeated trailing dots/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(/repeated trailing dots/);
    }
  });

  it('rejects empty hostname labels before advertising allowed URLs', () => {
    for (const entry of [
      'dev..example.com',
      'dev..example.com:443',
      '.dev..example.com',
      '.dev..example.com.',
      '..example.com',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/hostname labels must not be empty/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(
        /hostname labels must not be empty/,
      );
    }
  });

  it('rejects empty hostnames and URL authority, path, query, or fragment syntax', () => {
    for (const entry of ['.', ':8080', '[]']) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/hostname is empty/);
    }
    for (const entry of [
      'dev.example@attacker.example',
      'user:pass@attacker.example',
      'dev.example.com/path',
      'dev.example.com?query',
      'dev.example.com#fragment',
      'dev.example.com\\attacker.example',
      'http://dev.example.com',
      'dev.example.com evil.example.com',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(
        /without credentials, path, query, or fragment/,
      );
    }
  });

  it('rejects bracketed non-IPv6 hosts, junk after brackets, and non-numeric ports', () => {
    for (const entry of [
      '[dev.example.com]junk',
      '[dev.example.com]',
      '[2001:db8::10]junk',
      '[2001:db8::10]:abc',
      '[::1]:',
    ]) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/brackets must contain an IPv6 address/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(
        /brackets must contain an IPv6 address/,
      );
    }
    for (const entry of ['dev.example.com:abc', 'dev.example.com:', 'foo:bar:baz']) {
      expect(() => assertValidAllowedHost(entry)).toThrow(/Invalid allowed host/);
      expect(() => createHostCheck({ extra: [entry] })).toThrow(/Invalid allowed host/);
    }
  });
});

describe('isAllowedHost (default allow set)', () => {
  const allow = ['localhost', 'localhost:80', 'foo.localhost', '127.0.0.1', '127.0.0.1:58627', '[::1]', '::1', '8.8.8.8'];

  for (const host of allow) {
    it(`allows ${host}`, () => {
      expect(isAllowedHost(host, {})).toBe(true);
    });
  }

  const deny = ['evil.example.test', 'evil.example.test:80', '127.0.0.1.evil.example.test'];

  for (const host of deny) {
    it(`denies ${host}`, () => {
      expect(isAllowedHost(host, {})).toBe(false);
    });
  }

  it('denies a missing Host header', () => {
    expect(isAllowedHost(undefined, {})).toBe(false);
  });
});

describe('isAllowedHost (boundHost)', () => {
  it('allows the bound host', () => {
    expect(isAllowedHost('myhost', { boundHost: 'myhost' })).toBe(true);
  });

  it('strips the port on both sides', () => {
    expect(isAllowedHost('myhost:1234', { boundHost: 'myhost:8080' })).toBe(true);
  });

  it('still denies unrelated hosts', () => {
    expect(isAllowedHost('otherhost', { boundHost: 'myhost' })).toBe(false);
  });
});

describe('isAllowedHost (extra)', () => {
  it('matches a subdomain wildcard', () => {
    expect(isAllowedHost('a.example.com', { extra: ['.example.com'] })).toBe(true);
  });

  it('matches the bare domain of a wildcard', () => {
    expect(isAllowedHost('example.com', { extra: ['.example.com'] })).toBe(true);
  });

  it('does not match a partial suffix', () => {
    expect(isAllowedHost('baddexample.com', { extra: ['.example.com'] })).toBe(false);
  });

  it('matches an exact entry', () => {
    expect(isAllowedHost('foo', { extra: ['foo'] })).toBe(true);
  });

  it('matches case-insensitively and ignores trailing dots on both sides', () => {
    expect(isAllowedHost('dev.example.com:58627', { extra: ['Dev.Example.com.'] })).toBe(true);
    expect(isAllowedHost('dev.example.com.:58627', { extra: ['dev.example.com'] })).toBe(true);
  });

  it('normalizes case and trailing dots on wildcard entries', () => {
    expect(isAllowedHost('a.example.com:58627', { extra: ['.Example.COM.'] })).toBe(true);
    expect(isAllowedHost('example.com.:58627', { extra: ['.Example.COM'] })).toBe(true);
    expect(isAllowedHost('baddexample.com:58627', { extra: ['.Example.COM'] })).toBe(false);
  });

  it('accepts bracketed IPv6 Host headers for IPv6 allowlist entries', () => {
    expect(isAllowedHost('[2001:db8::10]:58627', { extra: ['2001:db8::10'] })).toBe(true);
    expect(isAllowedHost('[2001:db8::10]:58627', { extra: ['[2001:0db8:0:0:0:0:0:10]'] })).toBe(
      true,
    );
  });

  it('still rejects lookalike hosts after normalization', () => {
    expect(
      isAllowedHost('127.0.0.1.evil.example.test:58627', {
        extra: ['Dev.Example.com.', '2001:db8::10'],
      }),
    ).toBe(false);
  });
});

describe('isAllowedHost (disable)', () => {
  it('allows everything when disabled', () => {
    expect(isAllowedHost('evil.example.test', { disable: true })).toBe(true);
  });
});

describe('parseAllowedHosts', () => {
  it('splits, trims, and drops empties', () => {
    expect(parseAllowedHosts({ KIMI_CODE_ALLOWED_HOSTS: ' a, .b.example.com, ' })).toEqual([
      'a',
      '.b.example.com',
    ]);
  });

  it('returns [] when unset', () => {
    expect(parseAllowedHosts({})).toEqual([]);
  });
});

describe('isHostCheckDisabled', () => {
  it('is true when set to "1"', () => {
    expect(isHostCheckDisabled({ KIMI_CODE_DISABLE_HOST_CHECK: '1' })).toBe(true);
  });

  it('is false when unset', () => {
    expect(isHostCheckDisabled({})).toBe(false);
  });
});

describe('createHostCheck (onRequest hook)', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = Fastify();
    app.addHook('onRequest', createHostCheck({}).onRequest);
    app.get('/api/v1/probe', async () => ({ ok: true }));
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('rejects a disallowed Host with the 40301 envelope', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/probe',
      headers: { host: 'evil.example.test' },
    });
    expect(res.statusCode).toBe(403);
    const body = res.json() as Record<string, unknown>;
    expect(body['code']).toBe(40301);
    expect(body['msg']).toBe(
      "Invalid Host header: evil.example.test; allow this host with KIMI_CODE_ALLOWED_HOSTS=evil.example.test or 'kimi web --allowed-host evil.example.test'.",
    );
    expect(body['data']).toBeNull();
    expect(typeof body['request_id']).toBe('string');
  });

  it('allows the default app.inject Host (localhost:80)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/probe' });
    expect(res.statusCode).toBe(200);
  });
});

describe('startServer allowedHosts — env + option merge', () => {
  const ENV_KEY = 'KIMI_CODE_ALLOWED_HOSTS';
  let server: RunningServer | undefined;
  let home: string | undefined;

  afterEach(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  it('appends opts.allowedHosts to KIMI_CODE_ALLOWED_HOSTS instead of replacing it', async () => {
    vi.stubEnv(ENV_KEY, 'env-only.example.com');
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-host-merge-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      allowedHosts: ['opt-only.example.com'],
    });
    const token = server.authTokenService.getToken();
    const probe = async (host: string): Promise<number> => {
      const res = await (server as RunningServer).app.inject({
        method: 'GET',
        url: '/api/v1/meta',
        headers: { host, authorization: `Bearer ${token}` },
      });
      return res.statusCode;
    };

    expect(await probe('env-only.example.com')).toBe(200);
    expect(await probe('opt-only.example.com')).toBe(200);
    expect(await probe('evil.example.com')).toBe(403);
  });

  it('rejects malformed allowed hosts before listening or allocating server resources', async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-host-invalid-'));
    const instancesDir = join(home, 'server', 'instances');
    await expect(
      startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        instancesDir,
        logLevel: 'silent',
        allowedHosts: ['dev.example.com..'],
      }),
    ).rejects.toThrow(/Invalid allowed host "dev\.example\.com\.\.": repeated trailing dots/);
    expect(existsSync(join(home, 'server'))).toBe(false);

    vi.stubEnv(ENV_KEY, 'env.example.com..');
    await expect(
      startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        instancesDir,
        logLevel: 'silent',
      }),
    ).rejects.toThrow(/Invalid allowed host "env\.example\.com\.\.": repeated trailing dots/);

    expect(await createInstanceRegistry({ instancesDir }).listLive()).toEqual([]);
    expect(existsSync(join(home, 'server'))).toBe(false);
  });

  it('accepts normalized banner URLs for unbracketed IPv6 and mixed-case trailing-dot hosts', async () => {
    vi.stubEnv(ENV_KEY, 'Env.Example.com.');
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-host-canonical-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      allowedHosts: ['Dev.Example.com.', '2001:db8::10', '.Wild.Example.com'],
    });
    const token = server.authTokenService.getToken();
    const probe = async (host: string): Promise<number> => {
      const res = await (server as RunningServer).app.inject({
        method: 'GET',
        url: '/api/v1/meta',
        headers: { host, authorization: `Bearer ${token}` },
      });
      return res.statusCode;
    };

    expect(await probe('env.example.com:58627')).toBe(200);
    expect(await probe('dev.example.com:58627')).toBe(200);
    expect(await probe('[2001:db8::10]:58627')).toBe(200);
    expect(await probe('a.wild.example.com:58627')).toBe(200);
    expect(await probe('evil.example.com:58627')).toBe(403);
  });
});
