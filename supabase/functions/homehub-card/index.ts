// HomeHub's Card: one person's reading progress, for HomeHub's Today strip.
//
// GET with `Authorization: Bearer <HOMEHUB_CARD_SECRET>` (HomeHub's
// DAILY_READING_CARD_SECRET). Answers for one account only, HOMEHUB_CARD_EMAIL, so the
// secret can't be used to read anyone else's progress. The card itself is card.js.
//
// Secrets: HOMEHUB_CARD_SECRET, HOMEHUB_CARD_EMAIL, HOMEHUB_CARD_TZ (optional, default
// America/New_York). Uses the service role key the platform provides.

import { cardFor, parsePlan } from './card.js';

const PLAN_URL = 'https://thewahlstedts.github.io/daily-reading/plan.txt';
const env = (k: string) => Deno.env.get(k) ?? '';

// Compare digests so the check takes the same time however much matches.
async function secretMatches(given: string, expected: string): Promise<boolean> {
  if (!expected) return false;
  const hash = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([hash(given), hash(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function supabase(path: string) {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const res = await fetch(`${env('SUPABASE_URL')}${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`${path.split('?')[0]} ${res.status}`);
  return res.json();
}

// The account's id, by email. Kept for the life of the instance.
let ownerId = '';
async function owner(email: string): Promise<string> {
  if (ownerId) return ownerId;
  for (let page = 1; page <= 20; page++) {
    const { users } = await supabase(`/auth/v1/admin/users?page=${page}&per_page=200`);
    const hit = (users ?? []).find((u: { email?: string }) => u.email?.toLowerCase() === email.toLowerCase());
    if (hit) return (ownerId = hit.id);
    if (!users?.length || users.length < 200) break;
  }
  throw new Error('HOMEHUB_CARD_EMAIL has no account');
}

function localDate(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

Deno.serve(async (req) => {
  if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
  const given = (req.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  if (!(await secretMatches(given, env('HOMEHUB_CARD_SECRET')))) return new Response('Unauthorized', { status: 401 });
  const email = env('HOMEHUB_CARD_EMAIL');
  if (!email) return new Response('Not configured', { status: 503 });
  try {
    const id = await owner(email);
    const [rows, planRes] = await Promise.all([
      supabase(`/rest/v1/progress?select=data&user_id=eq.${encodeURIComponent(id)}`),
      fetch(PLAN_URL),
    ]);
    if (!planRes.ok) throw new Error(`plan.txt ${planRes.status}`);
    const plan = parsePlan(await planRes.text());
    const today = localDate(env('HOMEHUB_CARD_TZ') || 'America/New_York');
    return Response.json(cardFor(rows?.[0]?.data, plan, today), { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    // HomeHub keeps its last good Card on any error.
    console.error('homehub-card:', e instanceof Error ? e.message : e);
    return new Response('Unavailable', { status: 502 });
  }
});
