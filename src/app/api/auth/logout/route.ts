import { NextResponse } from 'next/server';
import { createSupabaseAuthServerClient } from '@/lib/supabaseAuthServer';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

/** POST /api/auth/logout — завершує cookie-сесію Supabase Auth. */
export async function POST(): Promise<Response> {
  try {
    const client = await createSupabaseAuthServerClient();
    await client.auth.signOut();
  } catch (error) {
    console.error('Auth logout error:', error);
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
}
