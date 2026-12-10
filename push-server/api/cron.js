// Раз в день: напоминания о днях рождения и Новом годе. Vercel присылает CRON_SECRET в заголовке.
import worker from '../../worker/push.js';
import { makeEnv } from '../lib/env.js';

export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('Authorization') !== `Bearer ${secret}`) return new Response('forbidden', { status: 403 });
  let job;
  await worker.scheduled({}, makeEnv(), { waitUntil: (p) => { job = p; } });
  await job;
  return new Response('ok');
}
