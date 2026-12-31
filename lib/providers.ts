export type ProviderResult = {
  provider: "gemini" | "groq";
  model: string;
  text: string;
  latencyMs: number;
  wordCount: number;
  charCount: number;
  error?: string;
};

type Provider = ProviderResult["provider"];
const models = {
  gemini: ["gemini-3.5-flash-lite", "gemini-3.8-flash"],
  groq: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
};

function result(provider: Provider, model: string, started: number, text: string, error?: string): ProviderResult {
  return { provider, model, text, latencyMs: Math.round(performance.now() - started),
    wordCount: text.trim() ? text.trim().split(/\s+/).length : 0,
    charCount: text.length, ...(error ? { error } : {}) };
}

async function compare(provider: Provider, prompt: string): Promise<ProviderResult> {
  const started = performance.now();
  const gemini = provider === "gemini";
  const key = process.env[gemini ? "GEMINI_API_KEY" : "GROQ_API_KEY"]?.trim();
  const configured = process.env[gemini ? "GEMINI_MODEL" : "GROQ_MODEL"]?.trim().replace(/^models\//, "");
  const candidates = [...new Set([configured || models[provider][0], ...models[provider]])].slice(0, 2);
  let model = candidates[0];
  let message = "The provider is temporarily unavailable. Please retry.";
  if (!key) return result(provider, model, started, "", "The provider key is not configured.");
  for (const selected of candidates) {
    model = selected;
    try {
      const response = await fetch(gemini
        ? "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent"
        : "https://api.groq.com/openai/v1/chat/completions", {
        method: "POST", cache: "no-store", signal: AbortSignal.timeout(10500),
        headers: gemini ? {"Content-Type":"application/json","x-goog-api-key":key}
          : {"Content-Type":"application/json",Authorization:"Bearer " + key},
        body: JSON.stringify(gemini
          ? {contents:[{role:"user",parts:[{text:prompt}]}],generationConfig:{maxOutputTokens:4096}}
          : {model,messages:[{role:"user",content:prompt}],max_completion_tokens:4096,
            ...(model.startsWith("openai/gpt-oss") ? {reasoning_effort:"low"} : {})})
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const status = response.status;
        const credential = /api key.*(?:invalid|not valid|expired|leaked)/i.test(data?.error?.message || "")
          || data?.error?.details?.some?.((d: {reason?: string}) => /^API_KEY_/.test(d.reason || ""));
        if (status === 401 || status === 403 || credential) { message = "Provider key or account access needs attention."; break; }
        if (status === 429) { message = "Provider quota or rate limit reached. Try again later."; break; }
        if (status === 404 || status === 400 || status >= 500) {
          message = status >= 500 ? "Provider is temporarily unavailable. Please retry." : "Configured model is unavailable or rejected the request.";
          continue;
        }
        message = "The provider rejected the request. Try a different prompt.";
        break;
      }
      const candidate = data?.candidates?.[0];
      if (gemini && (data?.promptFeedback?.blockReason || ["SAFETY","RECITATION","BLOCKLIST","PROHIBITED_CONTENT","SPII"].includes(candidate?.finishReason))) {
        message = "The provider blocked this prompt. Try rephrasing."; break;
      }
      const output = gemini
        ? (candidate?.content?.parts || []).filter((p: {text?: string; thought?: boolean})=>typeof p.text === "string" && !p.thought).map((p: {text: string})=>p.text).join("\n").trim()
        : data?.choices?.[0]?.message?.content?.trim();
      if (output) return result(provider, model, started, output);
      message = "The provider returned no answer. Try a shorter prompt.";
    } catch {
      message = "The provider could not respond in time. Please retry.";
    }
  }
  return result(provider, model, started, "", message);
}

export const callGemini = (prompt: string) => compare("gemini", prompt);
export const callGroq = (prompt: string) => compare("groq", prompt);
