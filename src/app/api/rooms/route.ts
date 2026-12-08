// app/api/rooms/route.ts
import { prisma } from '@/lib/prisma';
import { getSharedOwnerId } from '@/lib/owner';
import crypto from 'crypto';

export const runtime = 'nodejs';

export function randomCode(len = 8) {
  // Each byte encodes to 2 hex chars, so we need ceil(len/2) bytes for len hex chars.
  return `R-${crypto.randomBytes(Math.ceil(len / 2)).toString('hex').toUpperCase().slice(0, len)}`;
}

export async function POST(req: Request) {
  try {
    const { code } = await req.json().catch(() => ({}));
    const roomCode = (code ?? randomCode()).toUpperCase();

    // owner is decided server-side (no per-user auth yet)
    const ownerId = await getSharedOwnerId();

    // find-or-create room
    const room = await prisma.room.upsert({
      where: { code: roomCode },
      update: {},
      create: { code: roomCode, createdBy: ownerId },
      select: { code: true },
    });

    return new Response(JSON.stringify({ code: room.code }), {
      headers: { 'content-type': 'application/json' },
    });
  } catch (err) {
    console.error('POST /api/rooms error', err);
    return new Response(JSON.stringify({ error: 'internal_error' }), { status: 500 });
  }
}
