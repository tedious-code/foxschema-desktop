/**
 * Stands in for GitHub, so a whole sign-in runs without an account or the
 * internet. The Fox server reaches it as the real github.com, through a proxy
 * given in its environment; every other address is refused.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

export interface FakeGitHub {
  env: Record<string, string>;
  close: () => void;
}

export async function startFakeGitHub(folder: string, email: string): Promise<FakeGitHub> {
  const key = join(folder, 'github-key.pem');
  const cert = join(folder, 'github-cert.pem');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=github.com',
      '-addext', 'subjectAltName=DNS:github.com,DNS:api.github.com', '-keyout', key, '-out', cert],
    { stdio: 'ignore' }
  );
  const answers: Record<string, unknown> = {
    '/login/oauth/access_token': { access_token: 'token' },
    '/user': { id: 4242 },
    '/user/emails': [{ email, primary: true, verified: true }],
  };
  const site = createHttps({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const body = answers[req.url ?? ''];
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
  });
  const proxy = createHttp((_req, res) => res.writeHead(502).end());
  proxy.on('connect', (req, socket) => {
    socket.on('error', () => {});
    if (!/^(api\.)?github\.com:443$/.test(req.url ?? '')) {
      socket.end('HTTP/1.1 502 Refused\r\n\r\n');
      return;
    }
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    site.emit('connection', socket);
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  return {
    env: {
      NODE_USE_ENV_PROXY: '1',
      HTTPS_PROXY: address,
      NO_PROXY: 'localhost,127.0.0.1',
      NODE_EXTRA_CA_CERTS: cert,
      SSO_GITHUB_CLIENT_ID: 'desktop-test',
      SSO_GITHUB_CLIENT_SECRET: 'desktop-test',
    },
    close: () => void proxy.close(),
  };
}
