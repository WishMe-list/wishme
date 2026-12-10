// /api/register, /api/unregister, /api/birthdays, /api/event — та же логика, что и в Cloudflare Worker.
import worker from '../../worker/push.js';
import { makeEnv } from '../lib/env.js';

async function handle(request) {
  const url = new URL(request.url);
  url.pathname = '/' + url.pathname.split('/').filter(Boolean).pop();
  const body = request.method === 'POST' ? await request.text() : undefined;
  return worker.fetch(new Request(url, { method: request.method, headers: request.headers, body }), makeEnv());
}

export const POST = handle;
export const OPTIONS = handle;
export const GET = handle;
