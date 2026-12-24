/**
 * Local helper to obtain an OAuth 2.0 Refresh Token for Google Drive API v3.
 * Usage:
 *   GDRIVE_CLIENT_ID=... GDRIVE_CLIENT_SECRET=... node scripts/get-gdrive-refresh-token.mjs
 */
import http from 'node:http';
import { URL } from 'node:url';

const clientId = process.env.GDRIVE_CLIENT_ID;
const clientSecret = process.env.GDRIVE_CLIENT_SECRET;
const redirectUri = 'http://127.0.0.1:8976/callback';

if (!clientId || !clientSecret) {
  console.error('Please set GDRIVE_CLIENT_ID and GDRIVE_CLIENT_SECRET environment variables.');
  process.exit(1);
}

const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
authUrl.searchParams.set('client_id', clientId);
authUrl.searchParams.set('redirect_uri', redirectUri);
authUrl.searchParams.set('response_type', 'code');
authUrl.searchParams.set('scope', 'https://www.googleapis.com/auth/drive.file');
authUrl.searchParams.set('access_type', 'offline');
authUrl.searchParams.set('prompt', 'consent');

console.log('\nOpen this URL in your browser (sign in with sale.acfoods001@gmail.com):\n');
console.log(authUrl.toString(), '\n');

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', redirectUri);
  if (reqUrl.pathname !== '/callback') {
    res.writeHead(404).end('Not found');
    return;
  }
  const code = reqUrl.searchParams.get('code');
  if (!code) {
    res.writeHead(400).end('Missing code');
    return;
  }
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  const data = await tokenRes.json();
  console.log('\nResult:\n', JSON.stringify(data, null, 2));
  if (data.refresh_token) {
    console.log('\nRun: npx wrangler secret put GDRIVE_REFRESH_TOKEN');
  }
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Authorized! Check your terminal for the refresh_token.');
  server.close();
});

server.listen(8976, '127.0.0.1');
