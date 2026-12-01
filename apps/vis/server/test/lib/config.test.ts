import { afterEach, describe, expect, it } from 'bun:test';

import { hostForUrl, isLoopbackHost, resolvePort, resolveVisAuthToken } from '../../src/config';

describe('hostForUrl', () => {
  it('brackets a bare IPv6 literal for use in a URL', () => {
    expect(hostForUrl('::1')).toBe('[::1]');
  });

  it('leaves an IPv4 literal unchanged', () => {
    expect(hostForUrl('127.0.0.1')).toBe('127.0.0.1');
  });

  it('leaves a hostname unchanged', () => {
    expect(hostForUrl('localhost')).toBe('localhost');
  });

  it('leaves an already-bracketed IPv6 literal unchanged', () => {
    expect(hostForUrl('[::1]')).toBe('[::1]');
  });
});

describe('isLoopbackHost', () => {
  it('accepts loopback literals', () => {
    for (const host of ['127.0.0.1', '127.1.2.3', 'localhost', '::1', '[::1]', '0:0:0:0:0:0:0:1']) {
      expect(isLoopbackHost(host)).toBe(true);
    }
  });

  it('rejects a hostname that only starts with "127."', () => {
    for (const host of ['127.0.0.1.example.com', '127.example.com', '127.0.0.1.nip.io']) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });

  it('rejects non-loopback literals and names', () => {
    for (const host of ['0.0.0.0', '10.0.0.1', '192.168.1.10', '127.0.0.256', 'localhost.example.com']) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });
});

describe('resolveVisAuthToken', () => {
  const saved = process.env['VIS_AUTH_TOKEN'];
  afterEach(() => {
    if (saved === undefined) delete process.env['VIS_AUTH_TOKEN'];
    else process.env['VIS_AUTH_TOKEN'] = saved;
  });

  it('requires a token for a host that only looks like loopback', () => {
    delete process.env['VIS_AUTH_TOKEN'];
    expect(() => resolveVisAuthToken('127.0.0.1.example.com')).toThrow(/VIS_AUTH_TOKEN is required/);
  });

  it('needs no token on a real loopback literal', () => {
    delete process.env['VIS_AUTH_TOKEN'];
    expect(resolveVisAuthToken('127.0.0.1')).toBeUndefined();
  });
});

describe('resolvePort', () => {
  const saved = process.env['PORT'];
  afterEach(() => {
    if (saved === undefined) delete process.env['PORT'];
    else process.env['PORT'] = saved;
  });

  it('defaults to 3001 when PORT is unset or empty', () => {
    delete process.env['PORT'];
    expect(resolvePort()).toBe(3001);
    process.env['PORT'] = '';
    expect(resolvePort()).toBe(3001);
  });

  it('accepts a plain decimal port', () => {
    process.env['PORT'] = '8080';
    expect(resolvePort()).toBe(8080);
    process.env['PORT'] = ' 8080 ';
    expect(resolvePort()).toBe(8080);
  });

  it('rejects a value that is not a plain decimal integer instead of binding another port', () => {
    for (const raw of ['80abc', 'abc', '8.5', '1e3', '0x50', '-1', '0', '70000']) {
      process.env['PORT'] = raw;
      expect(() => resolvePort()).toThrow(/PORT must be a decimal integer/);
    }
  });
});
