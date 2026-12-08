import { describe, it, expect, beforeEach, vi } from 'vitest';
import { prisma } from '@/lib/prisma';

const { mockChatCreate } = vi.hoisted(() => ({ mockChatCreate: vi.fn() }));
const { mockImagesGenerate } = vi.hoisted(() => ({ mockImagesGenerate: vi.fn() }));
const { mockUpload } = vi.hoisted(() => ({ mockUpload: vi.fn() }));

vi.mock('@/lib/prisma', () => {
  const prisma: any = {
    story: { findUnique: vi.fn(), update: vi.fn() },
    photo: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
  };
  // Interactive transactions receive a client; reuse the same mocks for it
  prisma.$transaction = vi.fn((fn: (tx: unknown) => unknown) => fn(prisma));
  return { prisma };
});

vi.mock('openai', () => ({
  default: vi.fn().mockReturnValue({
    chat: { completions: { create: mockChatCreate } },
    images: { generate: mockImagesGenerate },
  }),
}));

vi.mock('cloudinary', () => ({
  v2: { config: vi.fn(), uploader: { upload: mockUpload } },
}));

const mockFetch = vi.fn();
global.fetch = mockFetch as any;

function makeParams(id: string, index: string) {
  return { params: Promise.resolve({ id, index }) };
}

const readyStory = {
  status: 'READY',
  panelMap: [
    { index: 0, photoId: 'photo-1', narration: 'The hero leaps.' },
    { index: 1, photoId: 'photo-2', narration: 'Villain laughs.' },
  ],
};

describe('POST /api/story/[id]/panels/[index]/comicify', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CLOUDINARY_CLOUD_NAME = 'test';
    vi.mocked(prisma.story.update).mockResolvedValue({} as any);
    mockFetch.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    } as any);
    mockChatCreate.mockResolvedValue({
      choices: [{ message: { content: 'A hero in a cape leaping between buildings.' } }],
    });
    mockImagesGenerate.mockResolvedValue({ data: [{ b64_json: 'abc123' }] });
    mockUpload.mockResolvedValue({ secure_url: 'https://res.cloudinary.com/test/comic.png' });
  });

  it('bounds the OpenAI client with an explicit timeout and limited retries', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue(null);
    const OpenAI = (await import('openai')).default;
    const { AI_MAX_RETRIES } = await import('@/lib/ai/config');

    const { POST } = await import('./route');
    await POST(new Request('http://localhost'), makeParams('s1', '0'));

    expect(OpenAI).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: expect.any(Number), maxRetries: AI_MAX_RETRIES })
    );
  });

  it('returns 404 when story not found', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue(null);

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '0'));

    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.error).toBe('not_found');
  });

  it('returns 400 when story is not READY', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue({
      ...readyStory,
      status: 'PROCESSING',
    } as any);

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '0'));

    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe('story_not_ready');
  });

  it('returns 404 when panel index does not exist', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue(readyStory as any);

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '99'));

    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.error).toBe('not_found');
  });

  it('returns 400 when panel has no photoId', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue({
      status: 'READY',
      panelMap: [{ index: 0, narration: 'No photo here.' }],
    } as any);

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '0'));

    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe('no_photo');
  });

  it('returns 404 when photo record not found', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue(readyStory as any);
    vi.mocked(prisma.photo.findUnique).mockResolvedValue(null);

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '0'));

    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.error).toBe('not_found');
  });

  it('refuses to fetch a stored photo URL outside our Cloudinary cloud', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue(readyStory as any);
    vi.mocked(prisma.photo.findUnique).mockResolvedValue({
      storageUrl: 'http://169.254.169.254/latest/meta-data/',
    } as any);

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('story-1', '0'));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_photo_url');
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockChatCreate).not.toHaveBeenCalled();
  });

  it('happy path: calls vision, generates image, uploads to Cloudinary, patches DB, returns URL', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue(readyStory as any);
    vi.mocked(prisma.photo.findUnique).mockResolvedValue({
      storageUrl: 'https://res.cloudinary.com/test/original.jpg',
    } as any);

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '0'));

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.generatedImageUrl).toBe('https://res.cloudinary.com/test/comic.png');

    // Vision called to describe the photo
    expect(mockChatCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gpt-4.1-mini' })
    );

    // Image model generate called with correct model
    expect(mockImagesGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gpt-image-1.5' })
    );

    // Cloudinary called with base64 data URI
    expect(mockUpload).toHaveBeenCalledWith(
      'data:image/png;base64,abc123',
      expect.objectContaining({ folder: expect.any(String) })
    );

    // DB updated with generatedImageUrl
    expect(prisma.story.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's1' },
        data: expect.objectContaining({
          panelMap: expect.arrayContaining([
            expect.objectContaining({ index: 0, generatedImageUrl: 'https://res.cloudinary.com/test/comic.png' }),
          ]),
        }),
      })
    );
  });

  it('patches panelMap under a row lock, preserving concurrent updates to other panels', async () => {
    const concurrentlyUpdated = {
      ...readyStory,
      panelMap: [
        readyStory.panelMap[0],
        { ...readyStory.panelMap[1], generatedImageUrl: 'https://res.cloudinary.com/test/other.png' },
      ],
    };
    vi.mocked(prisma.story.findUnique)
      .mockResolvedValueOnce(readyStory as any) // initial load
      .mockResolvedValueOnce(concurrentlyUpdated as any); // re-read inside the transaction
    vi.mocked(prisma.photo.findUnique).mockResolvedValue({
      storageUrl: 'https://res.cloudinary.com/test/original.jpg',
    } as any);

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '0'));
    expect(res.status).toBe(200);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const lockOrder = vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0];
    const rereadOrder = vi.mocked(prisma.story.findUnique).mock.invocationCallOrder[1];
    expect(lockOrder).toBeLessThan(rereadOrder);
    const [sqlParts] = vi.mocked(prisma.$queryRaw).mock.calls[0] as unknown as [string[]];
    expect(sqlParts.join('?')).toMatch(/FOR UPDATE/);

    expect(prisma.story.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: {
        panelMap: [
          { ...readyStory.panelMap[0], generatedImageUrl: 'https://res.cloudinary.com/test/comic.png' },
          concurrentlyUpdated.panelMap[1],
        ],
      },
    });
  });

  it('returns 500 when OpenAI vision throws (DB not updated)', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue(readyStory as any);
    vi.mocked(prisma.photo.findUnique).mockResolvedValue({
      storageUrl: 'https://res.cloudinary.com/test/original.jpg',
    } as any);
    mockChatCreate.mockRejectedValue(new Error('OpenAI error'));

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '0'));

    expect(res.status).toBe(500);
    expect(prisma.story.update).not.toHaveBeenCalled();
  });

  it('returns 500 when Cloudinary throws (DB not updated)', async () => {
    vi.mocked(prisma.story.findUnique).mockResolvedValue(readyStory as any);
    vi.mocked(prisma.photo.findUnique).mockResolvedValue({
      storageUrl: 'https://res.cloudinary.com/test/original.jpg',
    } as any);
    mockUpload.mockRejectedValue(new Error('Cloudinary error'));

    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost'), makeParams('s1', '0'));

    expect(res.status).toBe(500);
    expect(prisma.story.update).not.toHaveBeenCalled();
  });
});
