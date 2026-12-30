import { describe, expect, it } from 'vitest';
import {
  buildOfficialRcDeviceUrl,
  deviceSwitchUrl,
  deviceUrl,
  isRcLocation,
  officialRcRelayOrigin,
  readDeviceIdFromLocation,
  readReturnOrigin,
  stripRcDevicePrefix,
  withRcQuery,
} from '../../../src/renderer/core/lib/rcDevices';

describe('readDeviceIdFromLocation', () => {
  it('parses the id with or without a trailing slash', () => {
    expect(readDeviceIdFromLocation({ pathname: '/devices/dev-1/' })).toBe('dev-1');
    expect(readDeviceIdFromLocation({ pathname: '/devices/dev-1' })).toBe('dev-1');
  });

  it('decodes encoded ids', () => {
    expect(readDeviceIdFromLocation({ pathname: '/devices/a%20b/' })).toBe('a b');
  });

  it('rejects non-device and bare paths', () => {
    expect(readDeviceIdFromLocation({ pathname: '/' })).toBeUndefined();
    expect(readDeviceIdFromLocation({ pathname: '/sessions/abc' })).toBeUndefined();
    expect(readDeviceIdFromLocation({ pathname: '/devices/' })).toBeUndefined();
    expect(readDeviceIdFromLocation({ pathname: '/devices' })).toBeUndefined();
    expect(readDeviceIdFromLocation({ pathname: '/devices//sessions/abc' })).toBeUndefined();
  });

  it('takes the first segment on relay-prefixed deep links', () => {
    expect(readDeviceIdFromLocation({ pathname: '/devices/dev-1/sessions/sess_9/' })).toBe(
      'dev-1',
    );
    expect(readDeviceIdFromLocation({ pathname: '/devices/a/b' })).toBe('a');
  });

  it('rejects undecodable ids without throwing', () => {
    expect(readDeviceIdFromLocation({ pathname: '/devices/%E0%A4%A/' })).toBeUndefined();
  });
});

describe('stripRcDevicePrefix', () => {
  it('strips the device segment and keeps the route', () => {
    expect(stripRcDevicePrefix('/devices/dev-1/sessions/sess_9')).toBe('/sessions/sess_9');
    expect(stripRcDevicePrefix('/devices/dev-1/sessions/sess_9/')).toBe('/sessions/sess_9/');
    expect(stripRcDevicePrefix('/devices/dev-1/admin/sessions')).toBe('/admin/sessions');
  });

  it('maps the bare device page to root', () => {
    expect(stripRcDevicePrefix('/devices/dev-1/')).toBe('/');
    expect(stripRcDevicePrefix('/devices/dev-1')).toBe('/');
  });

  it('leaves non-device paths untouched', () => {
    expect(stripRcDevicePrefix('/')).toBe('/');
    expect(stripRcDevicePrefix('/sessions/abc')).toBe('/sessions/abc');
    expect(stripRcDevicePrefix('/devices/')).toBe('/devices/');
    expect(stripRcDevicePrefix('/devices//sessions/abc')).toBe('/devices//sessions/abc');
  });
});

describe('deviceUrl', () => {
  it('builds the canonical path with a trailing slash', () => {
    expect(deviceUrl('dev-1')).toBe('/devices/dev-1/');
  });

  it('encodes special characters', () => {
    expect(deviceUrl('a b')).toBe('/devices/a%20b/');
  });
});

describe('isRcLocation', () => {
  it('is true only for rc=1', () => {
    expect(isRcLocation({ search: '?rc=1' })).toBe(true);
    expect(isRcLocation({ search: '?from=x&rc=1' })).toBe(true);
    expect(isRcLocation({ search: '?rc=0' })).toBe(false);
    expect(isRcLocation({ search: '' })).toBe(false);
  });
});

describe('withRcQuery', () => {
  it('returns the path unchanged without rc params', () => {
    expect(withRcQuery('/sessions/abc', '')).toBe('/sessions/abc');
    expect(withRcQuery('/sessions/abc', '?foo=1&bar=2')).toBe('/sessions/abc');
  });

  it('carries rc and from, ignoring other params', () => {
    expect(withRcQuery('/sessions/abc', '?rc=1&from=kimi_code_cli&debug=1')).toBe(
      '/sessions/abc?rc=1&from=kimi_code_cli',
    );
  });

  it('carries each param independently and in stable order', () => {
    expect(withRcQuery('/', '?rc=1')).toBe('/?rc=1');
    expect(withRcQuery('/', '?from=kimi_code_cli')).toBe('/?from=kimi_code_cli');
    expect(withRcQuery('/', '?from=kimi_code_cli&rc=1')).toBe('/?rc=1&from=kimi_code_cli');
  });
});

describe('official RC device URLs', () => {
  it('maps account regions to official relay origins', () => {
    expect(officialRcRelayOrigin('mainland-cn')).toBe('https://code-rc.kimi.com');
    expect(officialRcRelayOrigin(null)).toBe('https://code-rc.kimi.com');
    expect(officialRcRelayOrigin('global')).toBe('https://code-rc.kimi.ai');
  });

  it('builds absolute official RC device URLs with optional return origin', () => {
    const plain = new URL(buildOfficialRcDeviceUrl('dev 1', 'https://code-rc.kimi.com'));
    expect(plain.origin).toBe('https://code-rc.kimi.com');
    expect(plain.pathname).toBe('/devices/dev%201/');
    expect(plain.searchParams.get('rc')).toBe('1');

    const withReturn = new URL(
      buildOfficialRcDeviceUrl('dev-2', 'https://code-rc.kimi.ai', 'http://127.0.0.1:58631'),
    );
    expect(withReturn.origin).toBe('https://code-rc.kimi.ai');
    expect(withReturn.pathname).toBe('/devices/dev-2/');
    expect(withReturn.searchParams.get('rc')).toBe('1');
    expect(withReturn.searchParams.get('return_origin')).toBe('http://127.0.0.1:58631');
  });

  it('reads only http(s) return origins and strips paths and queries', () => {
    expect(readReturnOrigin({ search: '?return_origin=http%3A%2F%2F127.0.0.1%3A58631' })).toBe(
      'http://127.0.0.1:58631',
    );
    expect(
      readReturnOrigin({ search: `?return_origin=${encodeURIComponent('https://192.168.1.8:58627/path?x=1')}` }),
    ).toBe('https://192.168.1.8:58627');
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'not a url', 'file:///etc/passwd']) {
      expect(readReturnOrigin({ search: `?return_origin=${encodeURIComponent(bad)}` })).toBeUndefined();
    }
    expect(readReturnOrigin({ search: '' })).toBeUndefined();
  });

  it('switches from local origin to official RC URL with return_origin, and inside RC via device path', () => {
    const fromLocal = new URL(
      deviceSwitchUrl(
        'dev-remote',
        { origin: 'http://192.168.1.9:58631', search: '?mTab=devices' },
        'https://code-rc.kimi.ai',
      ),
    );
    expect(fromLocal.origin).toBe('https://code-rc.kimi.ai');
    expect(fromLocal.pathname).toBe('/devices/dev-remote/');
    expect(fromLocal.searchParams.get('rc')).toBe('1');
    expect(fromLocal.searchParams.get('return_origin')).toBe('http://192.168.1.9:58631');

    const fromRc = deviceSwitchUrl(
      'dev-other',
      { origin: 'https://code-rc.kimi.ai', search: '?rc=1&from=kimi_code_cli&return_origin=http%3A%2F%2F127.0.0.1%3A58631' },
      'https://code-rc.kimi.ai',
    );
    expect(fromRc.startsWith('/devices/dev-other/?')).toBe(true);
    const rcQuery = new URLSearchParams(fromRc.split('?')[1]);
    expect(rcQuery.get('rc')).toBe('1');
    expect(rcQuery.get('from')).toBe('kimi_code_cli');
    expect(rcQuery.get('return_origin')).toBe('http://127.0.0.1:58631');
  });

  it('keeps only valid return_origin in withRcQuery', () => {
    const ok = withRcQuery('/devices/dev-2/', '?rc=1&return_origin=http%3A%2F%2F127.0.0.1%3A58631&foo=1');
    expect(new URLSearchParams(ok.split('?')[1]).get('return_origin')).toBe('http://127.0.0.1:58631');
    const bad = withRcQuery('/devices/dev-2/', '?return_origin=javascript%3Aalert(1)');
    expect(bad).toBe('/devices/dev-2/');
  });
});
