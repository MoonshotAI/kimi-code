import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { FakeMcpHttpRequest, FakeMcpHttpResponse } from '#/fixtures/mcp-http';

export const FAKE_MCP_OAUTH_PATHS = {
  protectedResource: '/.well-known/oauth-protected-resource',
  authorizationServer: '/.well-known/oauth-authorization-server',
  register: '/oauth/register',
  authorize: '/oauth/authorize',
  approve: '/oauth/approve',
  token: '/oauth/token',
} as const;

export const FAKE_MCP_OAUTH_APPROVE = 'Approve';

export interface FakeMcpOAuthLog {
  readonly registrations: number;
  readonly approvals: number;
  readonly issuedTokens: readonly string[];
}

export interface FakeMcpOAuth extends FakeMcpOAuthLog {
  answer(request: FakeMcpHttpRequest): FakeMcpHttpResponse | undefined;
  challenge(request: FakeMcpHttpRequest): FakeMcpHttpResponse | undefined;
}

interface Client {
  readonly name: string;
  readonly redirectUris: readonly string[];
}

interface Consent {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string | null;
  readonly challenge: string;
}

const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/u;
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/u;

interface Grant extends Omit<Consent, 'state'> {
  used: boolean;
}

export function fakeMcpOAuth(name: string, origin: string, resource: string): FakeMcpOAuth {
  const clients = new Map<string, Client>();
  const consents = new Map<string, Consent>();
  const grants = new Map<string, Grant>();
  const tokens: string[] = [];
  let approvals = 0;
  const resourceMetadataUrl = `${origin}${FAKE_MCP_OAUTH_PATHS.protectedResource}${new URL(resource).pathname}`;
  const forThisServer = (requested: string | null) => requested !== null && URL.canParse(requested) && new URL(requested).href === new URL(resource).href;

  const metadata = {
    issuer: origin,
    authorization_endpoint: `${origin}${FAKE_MCP_OAUTH_PATHS.authorize}`,
    token_endpoint: `${origin}${FAKE_MCP_OAUTH_PATHS.token}`,
    registration_endpoint: `${origin}${FAKE_MCP_OAUTH_PATHS.register}`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  };

  const register = (request: FakeMcpHttpRequest): FakeMcpHttpResponse => {
    const body = parseObject(request.body);
    const redirectUris = body?.['redirect_uris'];
    if (body === undefined || !Array.isArray(redirectUris) || redirectUris.length === 0 || !redirectUris.every((uri) => typeof uri === 'string')) {
      return oauthError(400, 'invalid_client_metadata', 'redirect_uris must list at least one URI');
    }
    const clientId = randomUUID();
    const clientName = body['client_name'];
    clients.set(clientId, { name: typeof clientName === 'string' ? clientName : 'an application', redirectUris });
    return { status: 201, json: { ...body, client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000) } };
  };

  const authorize = (request: FakeMcpHttpRequest): FakeMcpHttpResponse => {
    const query = new URL(request.url, origin).searchParams;
    const clientId = query.get('client_id') ?? '';
    const client = clients.get(clientId);
    const redirectUri = query.get('redirect_uri') ?? '';
    const challenge = query.get('code_challenge') ?? '';
    const problem =
      client === undefined ? `unknown client_id ${JSON.stringify(clientId)}`
      : !client.redirectUris.includes(redirectUri) ? `redirect_uri ${JSON.stringify(redirectUri)} was not registered`
      : query.get('response_type') !== 'code' ? 'response_type must be code'
      : query.get('code_challenge_method') !== 'S256' || !S256_CHALLENGE.test(challenge) ? 'a S256 code_challenge is required'
      : !forThisServer(query.get('resource')) ? `resource must name this MCP server (${resource})`
      : undefined;
    if (problem !== undefined || client === undefined) return { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' }, text: `Invalid authorization request: ${problem ?? ''}` };
    const id = randomUUID();
    consents.set(id, { clientId, redirectUri, state: query.get('state'), challenge });
    return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, text: consentPage(name, client.name, id) };
  };

  const approve = (request: FakeMcpHttpRequest): FakeMcpHttpResponse => {
    const id = new URLSearchParams(request.body).get('request') ?? '';
    const consent = consents.get(id);
    if (consent === undefined) return { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' }, text: 'This authorization request is unknown or was already answered.' };
    consents.delete(id);
    approvals += 1;
    const code = randomBytes(24).toString('base64url');
    grants.set(code, { clientId: consent.clientId, redirectUri: consent.redirectUri, challenge: consent.challenge, used: false });
    const callback = new URL(consent.redirectUri);
    callback.searchParams.set('code', code);
    if (consent.state !== null) callback.searchParams.set('state', consent.state);
    return { status: 302, headers: { location: callback.toString() } };
  };

  const token = (request: FakeMcpHttpRequest): FakeMcpHttpResponse => {
    const form = new URLSearchParams(request.body);
    if (form.get('grant_type') !== 'authorization_code') return oauthError(400, 'unsupported_grant_type', 'only authorization_code is supported');
    const grant = grants.get(form.get('code') ?? '');
    if (grant === undefined || grant.used) return oauthError(400, 'invalid_grant', 'the authorization code is unknown or was already used');
    if (form.get('client_id') !== grant.clientId) return oauthError(400, 'invalid_grant', 'the code was issued to another client');
    if (form.get('redirect_uri') !== grant.redirectUri) return oauthError(400, 'invalid_grant', 'redirect_uri does not match the authorization request');
    if (!forThisServer(form.get('resource'))) return oauthError(400, 'invalid_target', `resource must name this MCP server (${resource})`);
    const verifier = form.get('code_verifier') ?? '';
    if (!CODE_VERIFIER.test(verifier)) return oauthError(400, 'invalid_grant', 'code_verifier must be 43 to 128 unreserved characters');
    if (createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) return oauthError(400, 'invalid_grant', 'code_verifier does not match the code_challenge');
    grant.used = true;
    const accessToken = randomBytes(24).toString('base64url');
    tokens.push(accessToken);
    return { status: 200, headers: { 'cache-control': 'no-store' }, json: { access_token: accessToken, token_type: 'Bearer', expires_in: 3600 } };
  };

  return {
    get registrations() {
      return clients.size;
    },
    get approvals() {
      return approvals;
    },
    issuedTokens: tokens,
    answer(request) {
      const { path, method } = request;
      if (method === 'GET' && path.startsWith(FAKE_MCP_OAUTH_PATHS.protectedResource)) return { status: 200, json: { resource, authorization_servers: [origin], bearer_methods_supported: ['header'] } };
      if (method === 'GET' && path === FAKE_MCP_OAUTH_PATHS.authorizationServer) return { status: 200, json: metadata };
      if (path.startsWith('/.well-known/')) return { status: 404, text: 'not found' };
      if (method === 'POST' && path === FAKE_MCP_OAUTH_PATHS.register) return register(request);
      if (method === 'GET' && path === FAKE_MCP_OAUTH_PATHS.authorize) return authorize(request);
      if (method === 'POST' && path === FAKE_MCP_OAUTH_PATHS.approve) return approve(request);
      if (method === 'POST' && path === FAKE_MCP_OAUTH_PATHS.token) return token(request);
      return undefined;
    },
    challenge(request) {
      const header = request.headers.authorization;
      if (header !== undefined && tokens.some((issued) => header === `Bearer ${issued}`)) return undefined;
      return {
        status: 401,
        headers: { 'www-authenticate': `Bearer error="invalid_token", resource_metadata="${resourceMetadataUrl}"` },
        json: { error: 'invalid_token', error_description: 'Authorize this MCP server first.' },
      };
    },
  };
}

function consentPage(server: string, client: string, request: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    `<head><meta charset="utf-8"><title>Authorize ${escapeHtml(server)}</title></head>`,
    '<body>',
    `<h1>Allow ${escapeHtml(client)} to use ${escapeHtml(server)}?</h1>`,
    `<form method="post" action="${FAKE_MCP_OAUTH_PATHS.approve}">`,
    `<input type="hidden" name="request" value="${escapeHtml(request)}">`,
    `<button type="submit">${FAKE_MCP_OAUTH_APPROVE}</button>`,
    '</form>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function oauthError(status: number, error: string, description: string): FakeMcpHttpResponse {
  return { status, json: { error, error_description: description } };
}

function parseObject(body: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(body) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
