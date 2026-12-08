// lib/ai/captions-openai.ts
import OpenAI from "openai";
import { z } from "zod";
import { safeJson } from "./structured";
import { AI_MAX_RETRIES, AI_REQUEST_TIMEOUT_MS, getCfg } from "./config";

export type PhotoIn = { id: string; url: string };
export type CaptionOut = { id: string; caption: string; tags: string[] };

const CaptionSchema = z.object({
  photos: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      caption: z.string().min(1).max(240),
      tags: z.array(z.string().min(1)).min(1).max(8),
    })
  ),
});

export async function captionPhotosOpenAI(
  photos: PhotoIn[],
  signal?: AbortSignal
): Promise<CaptionOut[]> {
  if (!photos.length) return [];
  const model = getCfg("openai").MODEL;
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY!,
    timeout: AI_REQUEST_TIMEOUT_MS,
    maxRetries: AI_MAX_RETRIES,
  });

  const system =
    "You are a factual photo describer. Be concise and avoid guesses. If unsure, say 'unidentified'. Return STRICT JSON.";

  const userParts: any[] = [
    {
      type: "text",
      text: [
        "For each attached image, return a one-line factual caption and 3–6 short tags.",
        "Focus: obvious landmarks/buildings, readable signage, clothing/props, animals, weather.",
        "No personal identity. No brand guesses unless clearly readable.",
        'STRICT JSON:\n{"photos":[{"index":0,"caption":"...","tags":["..."]}]}',
      ].join("\n"),
    },
  ];
  for (const p of photos) {
    userParts.push({ type: "image_url", image_url: { url: p.url } });
  }

  const supportsTemp = !model.startsWith("gpt-5") && !/^o\d/.test(model);
  const resp = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: userParts },
    ],
    ...(supportsTemp && { temperature: 0.2 }),
    max_completion_tokens: Math.min(16000, Math.max(2000, photos.length * 500)),
  }, { signal });

  const raw = (resp.choices?.[0]?.message?.content ?? "{}").trim();
  // parse + validate
  const parsed = CaptionSchema.safeParse(safeJson(raw));
  if (!parsed.success) {
    console.warn("[captions] schema fail:", parsed.error.issues);
    return [];
  }

  // map back to original photo ids via index
  const out: CaptionOut[] = [];
  for (const item of parsed.data.photos) {
    const i = item.index;
    if (Number.isInteger(i) && photos[i]) {
      out.push({
        id: photos[i].id,
        caption: item.caption.trim(),
        tags: item.tags.slice(0, 6),
      });
    }
  }
  return out;
}
