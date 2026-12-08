# Funny Photo Story

[![CI](https://github.com/eratchev/social-ai-poc/actions/workflows/test.yml/badge.svg)](https://github.com/eratchev/social-ai-poc/actions/workflows/test.yml)

A full-stack AI app (Next.js, Prisma, OpenAI/Anthropic) that turns a set of uploaded photos into a short comic story. A three-step LLM pipeline (beats, panels, narrative) produces typed, validated output, and finished stories can be shared via a public link.

**Live demo:** https://social-ai-poc.vercel.app/

---

## Overview

This is a proof-of-concept app. The parts worth looking at are:

- LLM output parsed and validated against Zod schemas at every step
- A provider interface shared by OpenAI, Anthropic and a mock provider
- A multi-step generation pipeline with per-step status updates
- The API design and data model for storing AI-generated stories

Photos are grouped into **rooms**. A generation request triggers a three-stage pipeline — beats, panels, narrative — producing a typed, validated story artifact. Stories can be published via a unique slug for public access.

```mermaid
sequenceDiagram
    participant Client
    participant Init as POST /api/story
    participant Run as POST /api/story/[id]/run
    participant LLM as LLM Provider
    participant DB as PostgreSQL

    Client->>Init: {roomCode, quality, ...}
    Init->>DB: Create Story (PENDING, params in prompt)
    Init-->>Client: {id}

    Client->>Run: POST (client also polls GET /api/story/[id])
    Run->>DB: Claim story: PENDING|ERROR -> PROCESSING (409 if already claimed)

    Run->>LLM: captionPhotos (optional, 12s budget)
    LLM-->>Run: captions (non-fatal if fails)

    Run->>LLM: genBeats(photos, captions)
    LLM-->>Run: Beat[] validated via Zod

    Run->>LLM: genPanels(beats)
    LLM-->>Run: Panel[] validated via Zod

    Run->>LLM: genNarrative(beats)
    LLM-->>Run: title + narrative

    Run->>DB: Update Story (beatsJson, panelMap, narrative, READY)
    Run-->>Client: {status, model, settings}
```

---

## Architectural Themes

### 1. Generation Pipeline

`POST /api/story` only validates the request and creates a `PENDING` story row holding the generation settings. The pipeline itself runs in `POST /api/story/[id]/run`, which first claims the story atomically (`PENDING | ERROR → PROCESSING`, `409` if another run already has it) and then executes:

1. **Caption pass** — Optional OpenAI vision call to attach semantic captions to photos. Non-fatal; pipeline continues on failure.
2. **Beat generation** — Produces a `Beat[]` array mapping story moments to specific photos.
3. **Panel layout** — Transforms beats into `Panel[]` with composition and dialogue instructions.
4. **Narrative** — Generates prose from the panel sequence.

Each stage is independently validated against Zod schemas before any downstream consumption. Results are written to typed JSON columns (`beatsJson`, `panelMap`), keeping the artifact self-contained. Story status tracks the full lifecycle: `PENDING → PROCESSING → READY | ERROR`, and a `phase` field (`beats | panels | narrative`) lets the client show progress while polling.

The pipeline has a 45s deadline. When it passes, an `AbortSignal` cancels in-flight SDK requests, and every SDK client is configured with an explicit per-request timeout and a single retry.

### 2. Provider Abstraction Layer

The AI layer is built around a `StoryProvider` interface, decoupling pipeline logic from any specific model or vendor. Provider resolution is automatic based on available credentials:

```
OpenAI → Anthropic → Mock
```

Each provider implements the same `genBeats`, `genPanels`, and `genNarrative` contracts. Model selection is driven by a **quality preset system** (`fast / balanced / premium`) mapping to concrete model IDs via environment config — enabling vendor experimentation, cost/latency tradeoff analysis, and controlled prompt evolution without touching business logic.

Structured output is normalized through `safeJson()` (strips LLM code fences) and validated with shared schemas before any downstream use.

### 3. Data Modeling and Persistence

Four core entities: `User`, `Room`, `Photo`, `Story`.

```mermaid
erDiagram
    User {
        string id
        string handle
    }
    Room {
        string id
        string code
        string createdBy
    }
    Photo {
        string id
        string storageUrl
        string caption
        string roomId
    }
    Story {
        string id
        string status
        json beatsJson
        json panelMap
        string narrative
        string shareSlug
        string roomId
    }

    User ||--o{ Room : owns
    Room ||--o{ Photo : contains
    Room ||--o{ Story : generates
```

- **Room** — Groups photos under a short, uppercase code. Entry point for all generation.
- **Photo** — References a Cloudinary asset. Stores optional AI-generated captions.
- **Story** — Owns the full generation artifact (`beatsJson`, `panelMap`, `narrative`), status lifecycle, and optional `shareSlug` for public access.
- **shareSlug** — Unique index enabling a fully public read path without authentication.

RLS is enabled on all tables, but only to block Supabase's public PostgREST/anon API. The app connects through Prisma as the database owner, which bypasses RLS, so RLS does **not** isolate data between users of this app.

### 4. Media Ingestion

Uploads bypass the application server entirely. The client fetches a short-lived signed credential from `GET /api/sign` and uploads directly to Cloudinary. The server only stores the metadata record afterwards, so the upload path stays fast and the server never handles image bytes. `POST /api/photos` accepts only `https://res.cloudinary.com/<CLOUDINARY_CLOUD_NAME>/...` URLs, because photo URLs are later fetched server-side.

### 5. Access Control

The whole app sits behind a **single shared password**, not per-user accounts. `POST /api/unlock` checks `UNLOCK_PASSWORD` with a constant-time comparison and sets an httpOnly, secure, `SameSite=Lax` cookie holding an expiring HMAC-SHA256 token signed with `SITE_ACCESS_SECRET`. The middleware verifies that signature on every non-public request and fails closed if the secret is unset.

Public routes: `/unlock`, `/api/unlock`, `/api/health`, `/s/*` and `/api/story/by-slug/*`. The public story API returns only story content, not the story id or room code.

Everyone who knows the password acts as one shared owner (the server picks the owner and ignores any client-supplied value). There is no per-user isolation: anyone who is unlocked can see and change every room.

---

## Why This Exists

This project explores how to structure an AI-backed app so it can be tested and its failures are easy to locate.

Questions it explores:

- How should LLM output be parsed and validated safely at each pipeline stage?
- What abstractions prevent vendor lock-in while preserving cost and latency flexibility?
- Where do failure domains live in a multi-step generation workflow?
- How should prompt boundaries be isolated to enable deterministic testing?
- How do you model AI-generated artifacts in a relational schema without losing structure?

---

## Tech Stack

| Concern | Technology |
|---|---|
| Framework | Next.js 16 (App Router) |
| Language | TypeScript |
| Database | PostgreSQL (Supabase) |
| ORM | Prisma |
| LLM Providers | OpenAI, Anthropic |
| Output Validation | Zod |
| Media CDN | Cloudinary |
| Styling | Tailwind CSS |
| Testing | Vitest, React Testing Library |
| Deployment | Vercel |

---

## API Surface

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/sign` | Issue signed Cloudinary upload credential |
| `POST` | `/api/photos` | Persist uploaded photo record |
| `POST` | `/api/story` | Create a `PENDING` story row (no AI calls) |
| `POST` | `/api/story/[id]/run` | Claim the story and run the generation pipeline |
| `GET` | `/api/story/[id]` | Fetch story by ID (status/phase polling) |
| `POST` | `/api/story/[id]/panels/[index]/comicify` | Generate a comic-style image for one panel |
| `POST` | `/api/story/[id]/share` | Assign public share slug |
| `GET` | `/api/story/by-slug/[slug]` | Fetch story by slug (public, no auth) |
| `POST` | `/api/rooms` | Create room |
| `POST` | `/api/unlock` | Check the site password and set the signed access cookie |

---

## Setup

### Prerequisites

- Node.js 20+, pnpm
- PostgreSQL (Supabase or local)
- OpenAI and/or Anthropic API key
- Cloudinary account (signed upload preset required)

### Installation

```bash
pnpm install
pnpm prisma migrate dev
```

### Environment Variables

```env
DATABASE_URL=

CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
CLOUDINARY_UPLOAD_PRESET=     # Must be a signed preset
CLOUDINARY_FOLDER=            # Default: social-ai-poc

OPENAI_API_KEY=               # At least one AI provider required
ANTHROPIC_API_KEY=

UNLOCK_PASSWORD=               # Shared site password
SITE_ACCESS_SECRET=            # Signs the access cookie; long random value, e.g. `openssl rand -hex 32`
```

`CLOUDINARY_CLOUD_NAME` is also used to validate photo URLs. If it or `SITE_ACCESS_SECRET` is unset, the corresponding requests are rejected.

Model configuration (optional — overrides quality preset defaults):

```env
OPENAI_MODEL_FAST=
OPENAI_MODEL_BALANCED=
OPENAI_MODEL_PREMIUM=
ANTHROPIC_MODEL_FAST=
ANTHROPIC_MODEL_BALANCED=
ANTHROPIC_MODEL_PREMIUM=
```

### Commands

```bash
pnpm dev                  # Start dev server (localhost:3000)
pnpm build                # Production build
pnpm lint                 # ESLint

pnpm test                 # Run test suite
pnpm test:watch           # Watch mode
pnpm test:coverage        # Coverage report

pnpm prisma generate      # Regenerate Prisma client after schema changes
pnpm prisma studio        # Database GUI
pnpm migrate:prod         # Run migrations against production
```

---

## Known Limitations / Next Steps

- **No per-user auth.** A shared password plus one shared owner. Real accounts, plus ownership checks on rooms, photos and stories, would be the next step before any multi-user use.
- **No rate limiting** on `/api/unlock` or on the AI endpoints (`/run`, `comicify`), so the password can be brute-forced and AI spend is unbounded. This needs a shared store (e.g. Redis/Upstash) to work on serverless.
- **The pipeline runs inside a request.** `/run` is bounded by the function's `maxDuration`. A durable job queue would allow longer runs and retries.
- **Structured output is parsed from free text** (`safeJson` + Zod). Native structured output (OpenAI `json_schema`, Anthropic tool use) would make parsing failures less likely.
- **Stories left in `PROCESSING`** by a crashed function are never reclaimed. A stale-claim timeout would fix that.
- No evaluation harness for output quality, and no tracing across the LLM calls.

---

## Status

Proof of concept, not running as a production service.

---

## License

[MIT](LICENSE)
