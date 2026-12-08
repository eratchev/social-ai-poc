// provider-anthropic.test.ts
//
// Bug 4: getCfg() called at module level captures env vars at import time.
// These tests verify that AnthropicProvider reads ANTHROPIC_MODEL at construct
// time (not at module-import time) so that env changes after import are respected.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Mock the Anthropic SDK so the browser-environment check doesn't throw in jsdom.
const mockCreate = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: { create: mockCreate },
  })),
}));

describe("AnthropicProvider — env vars read at construct/call time (Bug 4)", () => {
  const origModel = process.env.ANTHROPIC_MODEL;
  const origApiKey = process.env.ANTHROPIC_API_KEY;

  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-dummy";
    delete process.env.ANTHROPIC_MODEL;
  });

  afterEach(() => {
    if (origModel === undefined) delete process.env.ANTHROPIC_MODEL;
    else process.env.ANTHROPIC_MODEL = origModel;

    if (origApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = origApiKey;
  });

  it("modelName() reflects ANTHROPIC_MODEL set before construction", async () => {
    // Set the env var AFTER the module has already been imported once.
    // With the bug (module-level CFG/DEFAULT_MODEL), modelName() keeps
    // returning whatever was in the env at import time — not this new value.
    process.env.ANTHROPIC_MODEL = "claude-3-opus-20240229";

    const { AnthropicProvider } = await import("./provider-anthropic");
    const provider = new AnthropicProvider();

    expect(provider.modelName()).toBe("claude-3-opus-20240229");
  });

  it("modelName() falls back to 'claude-haiku-4-5-20251001' when ANTHROPIC_MODEL is unset", async () => {
    delete process.env.ANTHROPIC_MODEL;

    const { AnthropicProvider } = await import("./provider-anthropic");
    const provider = new AnthropicProvider();

    expect(provider.modelName()).toBe("claude-haiku-4-5-20251001");
  });

  it("two instances created with different ANTHROPIC_MODEL values return different modelName()", async () => {
    const { AnthropicProvider } = await import("./provider-anthropic");

    process.env.ANTHROPIC_MODEL = "model-alpha";
    const provider1 = new AnthropicProvider();

    process.env.ANTHROPIC_MODEL = "model-beta";
    const provider2 = new AnthropicProvider();

    // With the fix each constructor call reads getCfg() fresh.
    expect(provider1.modelName()).toBe("model-alpha");
    expect(provider2.modelName()).toBe("model-beta");
  });
});

describe("AnthropicProvider — bounded requests", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-dummy";
    mockCreate.mockReset();
  });

  it("configures the SDK client with an explicit timeout and limited retries", async () => {
    const Anthropic = (await import("@anthropic-ai/sdk")).default;
    const { AnthropicProvider } = await import("./provider-anthropic");
    const { AI_REQUEST_TIMEOUT_MS, AI_MAX_RETRIES } = await import("./config");
    new AnthropicProvider();

    expect(Anthropic).toHaveBeenLastCalledWith(
      expect.objectContaining({ timeout: AI_REQUEST_TIMEOUT_MS, maxRetries: AI_MAX_RETRIES })
    );
  });

  it("forwards the caller's AbortSignal to every SDK request", async () => {
    const { AnthropicProvider } = await import("./provider-anthropic");
    const controller = new AbortController();
    const provider = new AnthropicProvider({ signal: controller.signal });

    await provider.genBeats({ photos: [{ id: "p1", url: "http://x.com/1.jpg" }] }).catch(() => {});
    await provider.genPanels({ beats: [], photos: [], panelCount: 1 }).catch(() => {});
    await provider.genNarrative({ beats: [] }).catch(() => {});

    expect(mockCreate).toHaveBeenCalledTimes(3);
    for (const call of mockCreate.mock.calls) {
      expect(call[1]).toEqual({ signal: controller.signal });
    }
  });
});
