import { NextResponse } from 'next/server';
import OpenAI from 'openai';
import { v2 as cloudinary } from 'cloudinary';
import { prisma } from '@/lib/prisma';
import type { Panel } from '@/lib/ai/structured';
import { buildComicPrompt } from '@/lib/ai/comic-image';
import { AI_MAX_RETRIES, getComicifyConfig } from '@/lib/ai/config';
import { isAllowedCloudinaryUrl } from '@/lib/cloudinary-url';

export const runtime = 'nodejs';

// Image generation is slower than chat completions, so allow a longer per-request timeout.
const COMICIFY_REQUEST_TIMEOUT_MS = 120_000;

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string; index: string }> }
) {
  try {
    const openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      timeout: COMICIFY_REQUEST_TIMEOUT_MS,
      maxRetries: AI_MAX_RETRIES,
    });
    const { visionModel, imageModel } = getComicifyConfig();

    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });

    const { id: storyId, index: indexStr } = await params;
    const panelIndex = parseInt(indexStr, 10);

    if (isNaN(panelIndex)) {
      return NextResponse.json({ error: 'bad_request' }, { status: 400 });
    }

    // 1. Load story
    const story = await prisma.story.findUnique({
      where: { id: storyId },
      select: { status: true, panelMap: true },
    });

    if (!story) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }

    if (story.status !== 'READY') {
      return NextResponse.json({ error: 'story_not_ready' }, { status: 400 });
    }

    // 2. Find the panel by its logical index field
    const panels = (Array.isArray(story.panelMap) ? story.panelMap : []) as Panel[];
    const panel = panels.find((p) => p.index === panelIndex);

    if (!panel) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }

    if (!panel.photoId) {
      return NextResponse.json({ error: 'no_photo' }, { status: 400 });
    }

    // 3. Look up photo storageUrl
    const photo = await prisma.photo.findUnique({
      where: { id: panel.photoId },
      select: { storageUrl: true },
    });

    if (!photo) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }

    // Defence in depth: rows written before URL validation existed may point anywhere
    if (!isAllowedCloudinaryUrl(photo.storageUrl)) {
      return NextResponse.json({ error: 'invalid_photo_url' }, { status: 400 });
    }

    // 4. Fetch photo bytes and base64-encode for vision
    const photoRes = await fetch(photo.storageUrl);
    if (!photoRes.ok) {
      throw new Error(`Failed to fetch photo: ${photoRes.status}`);
    }
    const photoBuffer = Buffer.from(await photoRes.arrayBuffer());
    const photoB64 = photoBuffer.toString('base64');
    // Detect MIME type from URL extension, default to jpeg
    const ext = photo.storageUrl.split('.').pop()?.toLowerCase() ?? 'jpg';
    const mimeType = ext === 'png' ? 'image/png' : 'image/jpeg';

    // 5. Describe the photo with vision model
    const visionResponse = await openai.chat.completions.create({
      model: visionModel,
      max_completion_tokens: 300,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: { url: `data:${mimeType};base64,${photoB64}`, detail: 'low' },
            },
            {
              type: 'text',
              text: 'Describe this photo for a comic book artist: who is in it, what they look like, what they are doing, the setting, and the mood. Be concise and visual (2-3 sentences).',
            },
          ],
        },
      ],
    });

    const photoDescription = visionResponse.choices[0]?.message?.content ?? '';

    // 6. Generate comic illustration with image model
    // dall-e-3 requires response_format:'b64_json' to return base64;
    // gpt-image-1 / gpt-image-1.5 return b64_json by default and don't accept that param.
    const result = await openai.images.generate({
      model: imageModel,
      prompt: buildComicPrompt(panel, photoDescription),
      size: '1024x1024',
      ...(!imageModel.startsWith('gpt-image-') && { response_format: 'b64_json' }),
    });

    const b64json = result.data?.[0]?.b64_json;
    if (!b64json) {
      return NextResponse.json({ error: 'No image data returned from OpenAI' }, { status: 500 });
    }

    // 7. Upload to Cloudinary as a data URI
    const uploadResult = await cloudinary.uploader.upload(
      `data:image/png;base64,${b64json}`,
      { folder: process.env.CLOUDINARY_FOLDER ?? 'social-ai-poc' }
    );
    const generatedImageUrl = uploadResult.secure_url;

    // 8. Patch panelMap under a row lock so concurrent comicify calls for
    //    other panels of the same story cannot overwrite each other's results
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Story" WHERE id = ${storyId} FOR UPDATE`;
      const freshStory = await tx.story.findUnique({
        where: { id: storyId },
        select: { panelMap: true },
      });
      const latestPanels = (Array.isArray(freshStory?.panelMap) ? freshStory.panelMap : panels) as Panel[];
      const updatedPanelMap = latestPanels.map((p) =>
        p.index === panelIndex ? { ...p, generatedImageUrl } : p
      );
      await tx.story.update({
        where: { id: storyId },
        data: { panelMap: updatedPanelMap },
      });
    });

    return NextResponse.json({ generatedImageUrl });
  } catch (err) {
    console.error('POST /api/story/[id]/panels/[index]/comicify error:', err);
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
}
