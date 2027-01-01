import { NextResponse, type NextRequest } from 'next/server';
import { isMissingChatTable } from '@/lib/chat';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { CHAT_FLAG_HIDE_THRESHOLD } from '@/types/chat';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const DB_TIMEOUT_MS = 12_000;

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function errorResponse(error: string, status: number): NextResponse {
  return jsonResponse({ error }, status);
}

/**
 * POST /api/chat/flag — скарга на повідомлення чату.
 * Після 3 скарг повідомлення автоматично приховується (is_hidden = true).
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse('Некоректний формат запиту.', 400);
  }

  const rawId =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as { id?: unknown }).id
      : undefined;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return errorResponse('Некоректний ідентифікатор повідомлення.', 400);
  }

  try {
    const admin = getSupabaseAdmin();
    const { data: existing, error: findError } = await admin
      .from('chat_messages')
      .select('id, reports_flag, is_hidden')
      .eq('id', id)
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS))
      .maybeSingle();
    if (findError) {
      if (isMissingChatTable(findError)) {
        return errorResponse(
          'Таблиця чату ще не створена. Застосуйте міграцію 20270103_chat.sql.',
          503,
        );
      }
      throw findError;
    }
    if (!existing) {
      return errorResponse('Повідомлення не знайдено.', 404);
    }

    const row = existing as { reports_flag?: unknown; is_hidden?: unknown };
    const currentFlag = Number(row.reports_flag);
    const currentCount = Number.isFinite(currentFlag) && currentFlag > 0 ? Math.floor(currentFlag) : 0;

    if (row.is_hidden === true) {
      return jsonResponse({
        ok: true,
        id,
        reportsFlag: currentCount,
        hidden: true,
      });
    }

    const reportsFlag = Math.min(100, currentCount + 1);
    const hidden = reportsFlag >= CHAT_FLAG_HIDE_THRESHOLD;

    const { error: updateError } = await admin
      .from('chat_messages')
      .update({ reports_flag: reportsFlag, is_hidden: hidden })
      .eq('id', id)
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
    if (updateError) throw updateError;

    return jsonResponse({ ok: true, id, reportsFlag, hidden });
  } catch (error) {
    console.error('Не вдалося поскаржитися на повідомлення чату:', error);
    return errorResponse('Не вдалося надіслати скаргу. Спробуйте ще раз.', 500);
  }
}
