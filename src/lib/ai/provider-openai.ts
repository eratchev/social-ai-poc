// lib/ai/provider-openai.ts
import OpenAI from "openai";
import type { StoryProvider, Photo, Quality, ProviderOptions } from "./providers";
import {
  safeJson,
  validateBeats,
  validatePanels,
  type Beat,
  type Panel,
  COMIC_LIMITS,
} from "./structured";
import { AI_MAX_RETRIES, AI_REQUEST_TIMEOUT_MS, getCfg, getModelForQuality } from "./config";
import { enforcePhotoCoverage } from "./panels";
import { parseTitleNarrative } from "./text";
import { clampWords, enforceComicCaps } from "./comic-utils";
import type {
  ChatCompletionMessageParam,
  ChatCompletionContentPart,
} from "openai/resources/chat/completions";

/* ---------------------------------- utils ---------------------------------- */
/** GPT-5 and o-series models only support the default temperature (1). */
function supportsTemperature(model: string): boolean {
  return !model.startsWith("gpt-5") && !/^o\d/.test(model);
}

function makeUserContentWithImages(
  text: string,
  imageUrls: string[]
): ChatCompletionContentPart[] {
  const content: ChatCompletionContentPart[] = [{ type: "text", text }];
  for (const url of imageUrls) {
    content.push({ type: "image_url", image_url: { url } });
  }
  return content;
}

export class OpenAIProvider implements StoryProvider {
  private client: OpenAI;
  private cfg: ReturnType<typeof getCfg>;
  private defaultModel: string;
  private signal?: AbortSignal;

  constructor({ signal }: ProviderOptions = {}) {
    this.cfg = getCfg("openai");
    this.defaultModel = this.cfg.MODEL || "gpt-4o-mini";
    this.signal = signal;
    this.client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY!,
      timeout: AI_REQUEST_TIMEOUT_MS,
      maxRetries: AI_MAX_RETRIES,
    });
  }

  providerName() { return "openai"; }
  modelName() { return this.defaultModel; }

  private model(quality?: Quality) {
    return getModelForQuality("openai", quality);
  }

  async genBeats({
    photos,
    audience = "kids-10-12",
    tone = "wholesome",
    style = "funny",
    quality,
  }: {
    photos: Photo[];
    audience?: string;
    tone?: string;
    style?: string;
    quality?: Quality;
  }): Promise<Beat[]> {
    const system =
      "You are a storyboard editor for a humorous comic. Keep beats short and visual. Return strict JSON.";

    const text = [
      "Create an outline of 5–7 comic beats grounded in the attached photos.",
      `Audience: ${audience}. Tone: ${tone}. Style: ${style}.`,
      `Each beat: index, type (setup|inciting|rising|climax|twist|resolution|button),`,
      `summary (≤ ${COMIC_LIMITS.beatSummaryMax} chars, 1 short sentence), callouts[], imageRefs[] (indices by provided order).`,
      'Return STRICT JSON only: {"beats": Beat[] }',
      "",
      "Example beats JSON:",
      `{
        "beats": [
          {
            "index": 0,
            "type": "setup",
            "summary": "Zoey and a sunglasses-wearing puppy warm up with a soccer ball.",
            "callouts": ["sunglasses", "soccer ball"],
            "imageRefs": [0]
          },
          {
            "index": 1,
            "type": "rising",
            "summary": "They try a trick; the snack timeline gets weird.",
            "callouts": ["spin","gasp"],
            "imageRefs": [1]
          }
        ]
      }`,
      "",
      "The following images are attached in order. Use them to ground visual details.",
      "",
      "Use these short factual captions to stay accurate (do not invent):",
      photos.map((p, i) => `- [${i}] ${p.caption ? `"${p.caption}"` : "(no caption)"}`).join("\n"),
    ].join("\n");

    const messages: ChatCompletionMessageParam[] = this.cfg.VISION_BEATS
      ? [
          { role: "system", content: system },
          {
            role: "user",
            content: makeUserContentWithImages(
              text,
              photos.map((p) => p.url)
            ),
          },
        ]
      : [
          { role: "system", content: system },
          {
            role: "user",
            content: [
              {
                type: "text",
                text:
                  text +
                  "\n\nPhoto order:\n" +
                  photos.map((p, i) => `- [${i}] ${p.url}`).join("\n"),
              },
            ],
          },
        ];

    const resolvedModel = this.model(quality);
    const resp = await this.client.chat.completions.create({
      model: resolvedModel,
      messages,
      ...(supportsTemperature(resolvedModel) && { temperature: this.cfg.TEMPERATURE }),
      max_completion_tokens: this.cfg.MAX_TOKENS,
    }, { signal: this.signal });

    const raw = resp.choices?.[0]?.message?.content ?? "{}";
    const json = safeJson<{ beats: unknown }>(raw);
    return validateBeats(json.beats);
  }

  async genPanels({
    beats,
    photos,
    panelCount,
    quality,
  }: {
    beats: Beat[];
    photos: Photo[];
    panelCount: number;
    quality?: Quality;
  }): Promise<Panel[]> {
    const system =
      "You are a comic scriptwriter. Convert beats to panels. Return strict JSON.";

    const text = [
      `Produce ${panelCount} panels from the provided beats.`,
      "",
      "Comic rules:",
      `- Prefer *speech bubbles* over narration.`,
      `- Per panel: ONE narration (6–12 words max), and 0–${COMIC_LIMITS.bubblesPerPanel} bubbles (≤ 10 words each).`,
      `- Keep it punchy and visual; avoid stage directions.`,
      "",
      "JSON fields per panel:",
      "index, photoId (one of provided ids), narration, bubbles[{text,speaker?}], sfx[], alt.",
      "",
      "Photo usage rules:",
      "- Use EACH provided photoId at least once before reusing any photo.",
      "- Do NOT invent ids; only choose from the provided ids.",
      "",
      'Return STRICT JSON only: {"panels": Panel[] }',
      "",
      "Use these factual captions to anchor landmarks/signage/objects where visible:",
      photos.map((p, i) => `- [${i}] ${p.caption ? `"${p.caption}"` : "(no caption)"}`).join("\n"),
      "",
      "Example panel JSON:",
      `{
        "panels": [
          {
            "index": 0,
            "photoId": "ph_01",
            "narration": "Warm-up turns into a wild routine.",
            "bubbles": [
              { "speaker": "Puppy", "text": "I do strategy AND snacks." }
            ],
            "sfx": ["WHOOSH"],
            "alt": "Panel 1 reflecting setup beat"
          }
        ]
      }`,
      "",
      `Beats (JSON): ${JSON.stringify(beats).slice(0, 8000)}`,
      `Photo ids (order): ${photos.map((p, i) => `[${i}]=${p.id}`).join(", ")}`,
    ].join("\n");

    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: system },
      { role: "user", content: [{ type: "text", text }] },
    ];

    const resolvedModel = this.model(quality);
    const resp = await this.client.chat.completions.create({
      model: resolvedModel,
      messages,
      ...(supportsTemperature(resolvedModel) && { temperature: this.cfg.TEMPERATURE }),
      max_completion_tokens: this.cfg.MAX_TOKENS,
    }, { signal: this.signal });

    const raw = resp.choices?.[0]?.message?.content ?? "{}";
    const json = safeJson<{ panels: unknown }>(raw);

    const panelsValidated = validatePanels(json.panels);
    const panelsCovered = enforcePhotoCoverage(panelsValidated, photos);
    const panels = enforceComicCaps(panelsCovered);

    const validIds = new Set(photos.map((p) => p.id));
    return panels.map((p, i) => ({
      ...p,
      photoId: p.photoId && validIds.has(p.photoId)
        ? p.photoId
        : photos[i % photos.length].id,
    }));
  }

  async genNarrative({
    beats,
    audience = "kids-10-12",
    tone = "wholesome",
    style = "funny",
    wordCount = 90,
    quality,
  }: {
    beats: Beat[];
    audience?: string;
    tone?: string;
    style?: string;
    wordCount?: number;
    quality?: Quality;
  }): Promise<{ title: string; narrative: string }> {
    const system = "You write tiny punchy blurbs for comics.";

    const user = [
      `Write a ~${wordCount} word blurb in 2–3 short lines (not a scene-by-scene recap).`,
      "End on a light punchline.",
      "",
      "Output format (STRICT):",
      "First line: the title of the story.",
      "Then a blank line.",
      "Then the blurb.",
      "",
      `Audience: ${audience}. Tone: ${tone}. Style: ${style}.`,
      `Beats (JSON): ${JSON.stringify(beats).slice(0, 8000)}`,
    ].join("\n");

    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: system },
      { role: "user", content: user },
    ];

    const resolvedModel = this.model(quality);
    const resp = await this.client.chat.completions.create({
      model: resolvedModel,
      messages,
      ...(supportsTemperature(resolvedModel) && { temperature: this.cfg.TEMPERATURE }),
      max_completion_tokens: this.cfg.MAX_TOKENS,
    }, { signal: this.signal });

    const raw = (resp.choices?.[0]?.message?.content ?? "").trim();
    return parseTitleNarrative(raw);
  }
}
