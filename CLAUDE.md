# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development
pnpm dev          # Start Next.js dev server on localhost:3000
pnpm build        # Production build
pnpm lint         # ESLint

# Tests (Vitest)
pnpm test              # Run all tests once
pnpm test:watch        # Watch mode
pnpm test:coverage     # Coverage report
pnpm test:ui           # Vitest UI

# Run a single test file
pnpm vitest run src/lib/ai/structured.test.ts

# Prisma
pnpm prisma generate                    # Regenerate client after schema changes
pnpm prisma migrate dev                 # Create + apply migration in dev
pnpm prisma studio                      # GUI for local DB
pnpm prisma db seed                     # Seed (via ts-node)

# Production migrations (Supabase)
pnpm migrate:prod                       # runs scripts/migrate-supabase.sh .env.production
FORCE=true BACKUP=false pnpm migrate:prod   # skip confirmation & backup
```

## Architecture Overview

**Funny Photo Story** is a Next.js 16 (App Router) POC that lets users upload photos into "rooms," then generates AI comic-style stories from them.

### Request flow

1. **Upload** — Client (`UploadClient.tsx`) calls `GET /api/sign` to get a Cloudinary signed upload credential, uploads directly to Cloudinary, then POSTs the result to `POST /api/photos` which persists the photo record via Prisma.
2. **Generate** — `POST /api/story` creates a `PENDING` `Story` row holding the generation params. `POST /api/story/[id]/run` claims it atomically (`PENDING|ERROR → PROCESSING`, 409 otherwise) and runs the 3-step AI pipeline: `genBeats → genPanels → genNarrative`, after an optional `captionPhotosOpenAI` pass. The result is saved with status `READY`.
3. **Share** — `POST /api/story/[id]/share` generates a `shareSlug` and the story is viewable at `/s/[slug]`.

### AI provider layer (`src/lib/ai/`)

The provider system is the core abstraction:

- `providers.ts` — `StoryProvider` interface + `getStoryProvider(kind?)` factory. Provider resolution priority: OpenAI → Anthropic → Mock (based on available API keys).
- `config.ts` — `getCfg(kind)` reads env vars; `getModelForQuality(kind, quality)` maps `fast/balanced/premium` presets to concrete model IDs.
- `provider-openai.ts`, `provider-anthropic.ts`, `provider-mock.ts` — Concrete implementations.
- `structured.ts` — Canonical Zod schemas for `Beat` and `Panel`, plus `safeJson()` for stripping code fences from LLM outputs, and `validateBeats()` / `validatePanels()` validators used by all providers.
- `comic.ts`, `panels.ts`, `text.ts` — Prompt-building utilities.
- `captions-openai.ts` — Optional caption-generation pass (non-fatal if it fails).

### Database (`prisma/schema.prisma`)

PostgreSQL via Supabase. Four models: `User`, `Room`, `Photo`, `Story`.

- Rooms group photos. A `Room` has a short `code` (uppercased).
- `Story.beatsJson` and `Story.panelMap` are `Json` columns storing `Beat[]` and `Panel[]`.
- `Story.status` is `PENDING | PROCESSING | READY | ERROR`.
- `Story.shareSlug` is unique and enables the public `/s/[slug]` route.

### Access control

`src/middleware.ts` gates the entire app behind a `site_access` cookie holding an HMAC-signed, expiring token (`src/lib/site-access.ts`, keyed by `SITE_ACCESS_SECRET`; fails closed if unset). Public paths: `/unlock`, `/api/unlock`, `/api/health`, `/s/*`, `/api/story/by-slug/*`. There is no per-user auth: the owner is always the shared server-side `devuser` (`src/lib/owner.ts`).

### Routes

| Path | Purpose |
|---|---|
| `/` | Home — lists recent rooms |
| `/u/[roomCode]` | Room workspace — gallery, story controls, uploader |
| `/s/[slug]` | Shared story (public) |
| `/unlock` | Password gate |
| `GET /api/sign` | Cloudinary signed upload params |
| `POST /api/photos` | Persist uploaded photo |
| `POST /api/story` | Create PENDING story row |
| `POST /api/story/[id]/run` | Claim story and run pipeline (beats → panels → narrative) |
| `GET /api/story/[id]` | Fetch story by ID |
| `POST /api/story/[id]/share` | Assign shareSlug |
| `GET /api/story/by-slug/[slug]` | Fetch story by slug (public) |
| `GET/POST /api/unlock` | Cookie-based access grant |
| `POST /api/rooms` | Create room |

### Path alias

`@/` maps to `src/` (configured in both `tsconfig.json` and `vitest.config.mts`).

### Required environment variables

```
DATABASE_URL                   # PostgreSQL connection string
CLOUDINARY_CLOUD_NAME
CLOUDINARY_API_KEY
CLOUDINARY_API_SECRET
CLOUDINARY_UPLOAD_PRESET       # must be a signed preset
CLOUDINARY_FOLDER              # default: "social-ai-poc"
OPENAI_API_KEY                 # or ANTHROPIC_API_KEY (at least one required for AI)
ANTHROPIC_API_KEY
UNLOCK_PASSWORD                # site access password
SITE_ACCESS_SECRET             # HMAC key for the site_access cookie
```

Optional AI tuning vars: `OPENAI_MODEL`, `OPENAI_MODEL_FAST/BALANCED/PREMIUM`, `ANTHROPIC_MODEL`, `ANTHROPIC_MODEL_FAST/BALANCED/PREMIUM`, `OPENAI_TEMPERATURE`, etc.

### Test setup

Tests use Vitest + jsdom + React Testing Library. `src/test/setup.ts` mocks `next/navigation`, `next/link`, and `next/image`. All API routes use `export const runtime = "nodejs"`.
