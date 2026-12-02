// AI assistant for sorting books (desktop app, main process).
//
// The user picks a provider and model in Settings and connects it with their own API key (or a
// local Ollama server). Keys are encrypted with the operating system (Windows DPAPI via Electron
// safeStorage), stay in this process, and are never sent to the page. Requests carry only the
// book details needed for sorting: title, author, year, file name, genre and tags.
"use strict";
const { app, shell, safeStorage } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const AnthropicModule = require("@anthropic-ai/sdk");
const AI = require("../ai-core.js");

const Anthropic = AnthropicModule.default || AnthropicModule;
const TEST_BASE = process.env.BOOK_ORGANIZER_AI_TEST_URL || ""; // automated tests point every provider at a mock server
const TIMEOUT_MS = 180000;

const PROVIDERS = {
  anthropic: { name: "Anthropic (Claude)", needsKey: true, keyUrl: "https://console.anthropic.com/settings/keys", defaultModel: "claude-opus-5-5" },
  openai: { name: "OpenAI", needsKey: true, keyUrl: "https://platform.openai.com/api-keys", defaultModel: "" },
  gemini: { name: "Google Gemini", needsKey: true, keyUrl: "https://aistudio.google.com/apikey", defaultModel: "" },
  ollama: { name: "Ollama (runs on your PC, free)", needsKey: false, keyUrl: "https://ollama.com/download", defaultModel: "" },
};
// Claude models that accept server-side refusal fallbacks (fallbacks: "default").
const CLAUDE_FALLBACK_MODELS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

class AIError extends Error {}

module.exports = function registerAI(ipcMain) {
  const configFile = () => path.join(app.getPath("userData"), "ai.json");
  let config = { provider: "anthropic", models: {}, keys: {}, ollamaUrl: "http://localhost:11434" };
  const claudeCaps = new Map(); // model id -> capabilities from the Models API

  async function load() {
    try { config = { ...config, ...JSON.parse(await fs.readFile(configFile(), "utf8")) }; } catch { /* first run */ }
    if (!PROVIDERS[config.provider]) config.provider = "anthropic";
  }
  const save = () => fs.writeFile(configFile(), JSON.stringify(config, null, 2)).catch(() => {});

  // ---------- API keys (encrypted at rest) ----------
  function storeKey(provider, key) {
    if (safeStorage.isEncryptionAvailable()) config.keys[provider] = { enc: safeStorage.encryptString(key).toString("base64"), hint: key.slice(-4) };
    else config.keys[provider] = { plain: key, hint: key.slice(-4) }; // no OS keychain (rare): stored as-is in the app's own data folder
  }
  function getKey(provider) {
    const k = config.keys[provider];
    if (!k) return "";
    try { return k.enc ? safeStorage.decryptString(Buffer.from(k.enc, "base64")) : k.plain || ""; } catch { return ""; }
  }
  const modelOf = (provider) => config.models[provider] || PROVIDERS[provider].defaultModel || "";

  function status() {
    return {
      provider: config.provider,
      model: modelOf(config.provider),
      ollamaUrl: config.ollamaUrl,
      encrypted: safeStorage.isEncryptionAvailable(),
      providers: Object.entries(PROVIDERS).map(([id, p]) => ({
        id, name: p.name, needsKey: p.needsKey, keyUrl: p.keyUrl,
        hasKey: !p.needsKey || !!getKey(id),
        keyHint: config.keys[id] ? config.keys[id].hint : "",
        model: modelOf(id),
      })),
    };
  }
  function ready(provider = config.provider) {
    const p = PROVIDERS[provider];
    if (p.needsKey && !getKey(provider)) throw new AIError(`Add your ${p.name} API key in Settings → AI assistant first.`);
    if (!modelOf(provider)) throw new AIError("Choose a model in Settings → AI assistant first.");
  }

  // ---------- HTTP helper for the REST providers ----------
  async function http(url, { method = "GET", headers = {}, body } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
    } catch (err) {
      throw new AIError(err.name === "AbortError" ? "The AI service took too long to answer." : "Couldn't reach the AI service. Check your internet connection" + (url.includes("11434") || url.startsWith(config.ollamaUrl) ? " — and that Ollama is running on this PC." : "."));
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    if (!res.ok) {
      const msg = (data && (data.error && (data.error.message || data.error) || data.message)) || text.slice(0, 200) || res.statusText;
      const e = new AIError(friendlyStatus(res.status, typeof msg === "string" ? msg : JSON.stringify(msg)));
      e.status = res.status;
      e.raw = typeof msg === "string" ? msg : "";
      throw e;
    }
    return data;
  }
  function friendlyStatus(status, msg) {
    if (status === 401 || status === 403) return "The API key was rejected. Check it in Settings → AI assistant.";
    if (status === 404) return "That model wasn't found. Choose another one in Settings → AI assistant.";
    if (status === 429) return "The AI service is busy or your usage limit was reached. Try again in a minute.";
    if (status >= 500) return "The AI service had a problem. Try again shortly.";
    return "The AI service refused the request: " + String(msg).slice(0, 200);
  }

  // ---------- Providers ----------
  function claudeClient() {
    // Explicit address and credential, so environment variables on the PC (ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN…) never redirect requests or swap the key.
    return new Anthropic({ apiKey: getKey("anthropic"), authToken: null, baseURL: TEST_BASE || "https://api.anthropic.com", timeout: TIMEOUT_MS, maxRetries: 2 });
  }
  function claudeError(err) {
    if (err instanceof AIError) return err;
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return new AIError("The API key was rejected. Check it in Settings → AI assistant.");
    if (err instanceof Anthropic.NotFoundError) return new AIError("That model wasn't found. Choose another one in Settings → AI assistant.");
    if (err instanceof Anthropic.RateLimitError) return new AIError("Anthropic is busy or your usage limit was reached. Try again in a minute.");
    if (err instanceof Anthropic.APIConnectionError) return new AIError("Couldn't reach Anthropic. Check your internet connection.");
    if (err instanceof Anthropic.BadRequestError) return new AIError("Anthropic refused the request: " + String(err.message).slice(0, 200));
    if (err instanceof Anthropic.APIError) return new AIError(`Anthropic error ${err.status || ""}: ${String(err.message).slice(0, 200)}`);
    return new AIError(String((err && err.message) || err));
  }

  const listModels = {
    async anthropic() {
      const out = [];
      try {
        for await (const m of claudeClient().models.list()) {
          claudeCaps.set(m.id, m.capabilities || null);
          out.push({ id: m.id, name: m.display_name || m.id });
        }
      } catch (err) { throw claudeError(err); }
      return out;
    },
    async openai() {
      const data = await http(`${TEST_BASE || "https://api.openai.com"}/v1/models`, { headers: { authorization: `Bearer ${getKey("openai")}` } });
      const skip = /embedding|tts|whisper|dall-e|davinci|babbage|audio|realtime|moderation|image|transcribe|search|computer-use|sora/i;
      return (data.data || []).map((m) => m.id).filter((id) => !skip.test(id)).sort().map((id) => ({ id, name: id }));
    },
    async gemini() {
      const data = await http(`${TEST_BASE || "https://generativelanguage.googleapis.com"}/v1beta/models?pageSize=1000`, { headers: { "x-goog-api-key": getKey("gemini") } });
      return (data.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent") && !/embedding|aqa|image|tts/i.test(m.name))
        .map((m) => ({ id: m.name.replace(/^models\//, ""), name: m.displayName || m.name.replace(/^models\//, "") }));
    },
    async ollama() {
      const data = await http(`${TEST_BASE || config.ollamaUrl}/api/tags`);
      return (data.models || []).map((m) => ({ id: m.name, name: m.name }));
    },
  };

  const complete = {
    async anthropic(model, req) {
      const client = claudeClient();
      if (!claudeCaps.has(model)) {
        try { const m = await client.models.retrieve(model); claudeCaps.set(model, m.capabilities || null); } catch { claudeCaps.set(model, null); }
      }
      const caps = claudeCaps.get(model);
      const supports = (...keys) => { let c = caps; for (const k of keys) c = c && c[k]; return !!(c && c.supported); };
      const outputConfig = {};
      // Structured outputs guarantee the JSON shape where the model supports it; the answer is validated either way.
      if (!caps || supports("structured_outputs")) outputConfig.format = { type: "json_schema", schema: req.schema };
      // Sorting is a simple classification task, so low effort keeps it fast and inexpensive.
      if (caps && supports("effort", "low")) outputConfig.effort = "low";
      const params = {
        model,
        max_tokens: 16000,
        system: req.system,
        messages: [{ role: "user", content: outputConfig.format ? req.user : req.user + "\n\nAnswer with only the JSON object." }],
        ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
      };
      let msg;
      try {
        msg = CLAUDE_FALLBACK_MODELS.has(model)
          // If a safety classifier declines, the API retries on a fallback model in the same call.
          ? await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
          : await client.messages.create(params);
      } catch (err) { throw claudeError(err); }
      if (msg.stop_reason === "refusal") throw new AIError("The model declined to sort these books.");
      if (msg.stop_reason === "max_tokens") throw new AIError("The answer was cut off. Try fewer books at a time.");
      return msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    },
    async openai(model, req) {
      const url = `${TEST_BASE || "https://api.openai.com"}/v1/chat/completions`;
      const headers = { authorization: `Bearer ${getKey("openai")}` };
      const messages = [{ role: "system", content: req.system }, { role: "user", content: req.user }];
      let data;
      try {
        data = await http(url, { method: "POST", headers, body: { model, messages, response_format: { type: "json_schema", json_schema: { name: "library_sorting", strict: true, schema: req.schema } } } });
      } catch (err) {
        if (err.status !== 400 || !/response_format|json_schema|schema/i.test(err.raw || "")) throw err;
        // Older models without JSON-schema output: ask for a JSON object and validate it ourselves.
        messages[1].content += "\n\nAnswer with only a JSON object of the form {\"books\": [{\"id\", \"genre\", \"tags\", \"title\", \"author\", \"confidence\"}]}.";
        data = await http(url, { method: "POST", headers, body: { model, messages, response_format: { type: "json_object" } } });
      }
      const choice = (data.choices || [])[0] || {};
      if (choice.message && choice.message.refusal) throw new AIError("The model declined to sort these books.");
      if (choice.finish_reason === "length") throw new AIError("The answer was cut off. Try fewer books at a time.");
      return (choice.message && choice.message.content) || "";
    },
    async gemini(model, req) {
      const data = await http(`${TEST_BASE || "https://generativelanguage.googleapis.com"}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": getKey("gemini") },
        body: {
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: "user", parts: [{ text: req.user + "\n\nAnswer with only a JSON object of the form {\"books\": [{\"id\", \"genre\", \"tags\", \"title\", \"author\", \"confidence\"}]}." }] }],
          generationConfig: { responseMimeType: "application/json" },
        },
      });
      const cand = (data.candidates || [])[0];
      if (!cand) throw new AIError("The model declined to sort these books.");
      if (cand.finishReason === "MAX_TOKENS") throw new AIError("The answer was cut off. Try fewer books at a time.");
      return ((cand.content && cand.content.parts) || []).map((p) => p.text || "").join("");
    },
    async ollama(model, req) {
      const data = await http(`${TEST_BASE || config.ollamaUrl}/api/chat`, {
        method: "POST",
        body: { model, stream: false, format: req.schema, options: { temperature: 0 }, messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }] },
      });
      return (data.message && data.message.content) || "";
    },
  };

  // IPC handlers receive (event, ...args); the wrapped functions get just the args, and errors become { ok: false, error }.
  const wrap = (fn) => async (_event, ...args) => {
    try { return { ok: true, ...(await fn(...args)) }; } catch (err) { return { ok: false, error: err instanceof AIError ? err.message : claudeError(err).message }; }
  };

  // ---------- IPC ----------
  ipcMain.handle("ai-status", () => status());

  ipcMain.handle("ai-set", async (_e, patch) => {
    if (!patch || typeof patch !== "object") return status();
    if (PROVIDERS[patch.provider]) config.provider = patch.provider;
    if (typeof patch.model === "string" && patch.model.length <= 200) config.models[config.provider] = patch.model.trim();
    if (typeof patch.ollamaUrl === "string" && /^https?:\/\/[^\s]+$/i.test(patch.ollamaUrl.trim())) config.ollamaUrl = patch.ollamaUrl.trim().replace(/\/+$/, "");
    await save();
    return status();
  });

  ipcMain.handle("ai-set-key", wrap(async (provider, key) => {
    if (!PROVIDERS[provider] || !PROVIDERS[provider].needsKey) throw new AIError("This provider doesn't use an API key.");
    const k = String(key || "").trim();
    if (k.length < 10 || k.length > 400 || /\s/.test(k)) throw new AIError("That doesn't look like an API key. Copy the whole key and try again.");
    storeKey(provider, k);
    await save();
    return { status: status() };
  }));

  ipcMain.handle("ai-clear-key", async (_e, provider) => {
    if (PROVIDERS[provider]) { delete config.keys[provider]; await save(); }
    return status();
  });

  ipcMain.handle("ai-models", wrap(async (provider) => {
    if (!PROVIDERS[provider]) throw new AIError("Unknown provider");
    if (PROVIDERS[provider].needsKey && !getKey(provider)) throw new AIError("Add the API key first.");
    const models = await listModels[provider]();
    // Pick a sensible model automatically the first time.
    if (!config.models[provider] && models.length) {
      const preferred = PROVIDERS[provider].defaultModel;
      config.models[provider] = models.some((m) => m.id === preferred) ? preferred : models[0].id;
      await save();
    }
    return { models, status: status() };
  }));

  // Checking the connection lists the models: it proves the key works and costs nothing.
  ipcMain.handle("ai-test", wrap(async () => {
    ready();
    const models = await listModels[config.provider]();
    const model = modelOf(config.provider);
    if (models.length && !models.some((m) => m.id === model)) throw new AIError(`Connected, but the model “${model}” isn't available on this account. Choose another model.`);
    return { message: `Connected to ${PROVIDERS[config.provider].name}${model ? ` · ${model}` : ""}.` };
  }));

  ipcMain.handle("ai-sort", wrap(async (payload) => {
    ready();
    const { books, tasks, genres, allowNewGenres } = payload || {};
    const req = AI.buildRequest({ books, tasks, genres, allowNewGenres });
    const text = await complete[config.provider](modelOf(config.provider), req);
    return { suggestions: AI.parseSuggestions(text, { books, tasks, genres, allowNewGenres }) };
  }));

  ipcMain.handle("ai-open-key-page", (_e, provider) => {
    if (PROVIDERS[provider]) shell.openExternal(PROVIDERS[provider].keyUrl);
  });

  return { load };
};
