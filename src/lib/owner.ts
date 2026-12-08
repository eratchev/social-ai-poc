import { prisma } from '@/lib/prisma';

/**
 * There is no per-user authentication yet: everyone who passes the site
 * password acts as this single shared owner. The owner is decided on the
 * server and never taken from the request body, so clients cannot attribute
 * rooms, photos or stories to arbitrary users.
 */
export const SHARED_OWNER_HANDLE = 'devuser';

/** Ensure the shared owner exists and return its id. */
export async function getSharedOwnerId(): Promise<string> {
  const user = await prisma.user.upsert({
    where: { handle: SHARED_OWNER_HANDLE },
    update: {},
    create: { handle: SHARED_OWNER_HANDLE, displayName: SHARED_OWNER_HANDLE },
    select: { id: true },
  });
  return user.id;
}
