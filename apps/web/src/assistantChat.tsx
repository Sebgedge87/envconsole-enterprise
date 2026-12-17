import { Button, Field, Input, Textarea } from "@fluentui/react-components";
import { useState } from "react";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { ActionDialog } from "./dialog.js";
import { Section } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

interface Preset { label: string; format: "anthropic" | "openai" | "embed"; baseUrl?: string; model?: string; auth: string[]; apiVersion?: string; note: string }
interface Settings { provider: string; baseUrl?: string; model?: string; apiVersion?: string; auth: string; embedUrl?: string; maxTurns?: number }
interface ConfigData { configured: boolean; settings: Settings | null; keySaved: boolean; presets: Record<string, Preset>; canManage: boolean }
interface ChatTurn { role: "user" | "assistant"; text: string; steps?: { tool: string; ok: boolean }[] }

/** Model-backed Assistant chat using the organisation's configured AI provider and permission-filtered read tools. */
export function AssistantChat() {
  const cfg = useData<ConfigData>("/api/assistant/config");
  const [prompt, setPrompt] = useState("");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [openCfg, setOpenCfg] = useState(false);
  const [provider, setProvider] = useState("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [auth, setAuth] = useState("key");
  const [key, setKey] = useState("");
  const [embedUrl, setEmbedUrl] = useState("");
  const ask = useAction();
  const saveCfg = useAction();

  const presets = cfg.data?.presets ?? {};
  const openSettings = () => {
    saveCfg.clear();
    const s = cfg.data?.settings;
    const p = s?.provider ?? "openai";
    setProvider(p);
    setBaseUrl(s?.baseUrl ?? presets[p]?.baseUrl ?? "");
    setModel(s?.model ?? presets[p]?.model ?? "");
    setAuth(s?.auth ?? presets[p]?.auth[0] ?? "key");
    setEmbedUrl(s?.embedUrl ?? "");
    setKey("");
    setOpenCfg(true);
  };

  const changeProvider = (p: string) => {
    setProvider(p);
    setBaseUrl(presets[p]?.baseUrl ?? "");
    setModel(presets[p]?.model ?? "");
    setAuth(presets[p]?.auth[0] ?? "key");
  };

  const submitConfig = async () => {
    const ok = await saveCfg.run(async () => {
      await api("/api/assistant/config", {
        method: "PUT",
        body: { settings: { provider, baseUrl, model, auth, embedUrl }, ...(key.trim() ? { key: key.trim() } : {}) }
      });
    }, "AI provider settings saved.");
    if (ok) {
      setOpenCfg(false);
      cfg.again();
    }
  };

  const clearConfig = async () => {
    const ok = await saveCfg.run(async () => {
      await api("/api/assistant/config", { method: "PUT", body: { clear: true } });
    }, "AI provider cleared.");
    if (ok) {
      setOpenCfg(false);
      cfg.again();
    }
  };

  const sendQuestion = async () => {
    const q = prompt.trim();
    if (!q) return;
    const history = turns.map(({ role, text }) => ({ role, text }));
    setPrompt("");
    setTurns((prev) => [...prev, { role: "user", text: q }]);
    await ask.run(async () => {
      const res = await api<{ answer: string; steps: { tool: string; ok: boolean }[] }>("/api/assistant/chat", {
        method: "POST",
        body: { question: q, history }
      });
      setTurns((prev) => [...prev, { role: "assistant", text: res.answer, steps: res.steps }]);
    }, "");
  };

  const s = cfg.data?.settings;
  const preset = presets[provider];
  const content = () => {
    if (s?.provider === "copilot-studio" && s.embedUrl) return <p>Copilot Studio agent configured: <a href={s.embedUrl} target="_blank" rel="noreferrer">{s.embedUrl}</a></p>;
    if (cfg.data?.configured) return <>
            {turns.map((t, i) => (
              <div key={i} className={t.role === "user" ? "tile" : "card"} style={{ marginBottom: 10, padding: 12 }}>
                <strong>{t.role === "user" ? "You" : "Assistant"}</strong>
                <p style={{ whiteSpace: "pre-wrap", margin: "6px 0 0" }}>{t.text}</p>
                {!!t.steps?.length && <p className="muted small" style={{ marginTop: 6 }}>Tools used: {t.steps.map((st) => `${st.tool}${st.ok ? "" : " (failed)"}`).join(", ")}</p>}
              </div>
            ))}
            <div className="stack-form">
              <Field label="Ask the assistant">
                <Textarea rows={2} value={prompt} disabled={ask.busy} onChange={(_, d) => setPrompt(d.value)} placeholder="For example: What red findings are open in PROD and which licences can we reclaim?" />
              </Field>
              <div className="row-form">
                <Button appearance="primary" disabled={ask.busy || !prompt.trim()} onClick={() => void sendQuestion()}>{ask.busy ? "Thinking…" : "Ask"}</Button>
              </div>
              {ask.note}
            </div>
          </>;
    return <p className="muted small">No AI provider configured yet. Local reading search and direct read tools above continue to work without an AI provider.</p>;
  };
  const content2 = () => {
    if (provider === "copilot-studio") return <Field label="Web chat address" required>
          <Input value={embedUrl} disabled={saveCfg.busy} onChange={(_, d) => setEmbedUrl(d.value)} placeholder="https://copilotstudio.microsoft.com/..." />
        </Field>;
    return <>
        <Field label="Endpoint address" required>
          <Input value={baseUrl} disabled={saveCfg.busy} onChange={(_, d) => setBaseUrl(d.value)} />
        </Field>
        <Field label={provider === "azure-openai" ? "Deployment name" : "Model name"} required>
          <Input value={model} disabled={saveCfg.busy} onChange={(_, d) => setModel(d.value)} />
        </Field>
        {preset && preset.auth.length > 1 && (
          <Choice label="Sign-in method" value={auth} onChange={setAuth} options={preset.auth.map((v) => {
            const labelValue = () => {
              if (v === "key") return "API key";
              if (v === "entra") return "Entra (no key)";
              return "None (local model)";
            };
            return ({ value: v, label: labelValue() });
          })} />
        )}
        {auth === "key" && (
          <Field label="API key" hint={cfg.data?.keySaved ? "A key is already saved. Leave blank to keep it." : "Stored server-side and never sent back to the browser."}>
            <Input type="password" value={key} disabled={saveCfg.busy} onChange={(_, d) => setKey(d.value)} />
          </Field>
        )}
      </>;
  };
  const subValue = () => {
    if (s) return `Connected to ${presets[s.provider]?.label ?? s.provider}${s.model ? (" (" + s.model + ")") : ""}. Every tool call is read-only and filtered by your permissions.`;
    return "Connect an AI model (Claude, Azure OpenAI, OpenAI, local Ollama or Copilot Studio) to ask natural-language questions over your read-only tools.";
  };
  return <>
    <Section title="Model-backed chat"
      sub={subValue()}
      actions={<>
        {cfg.data?.canManage && <Button onClick={openSettings}>{cfg.data.configured ? "Configure AI provider" : "Set up AI provider"}</Button>}
        {!!turns.length && <Button onClick={() => setTurns([])}>Clear chat</Button>}
      </>}>
      {saveCfg.note}
      <State loading={cfg.loading && !cfg.data} error={cfg.error}>
        {content()}
      </State>
    </Section>
    {openCfg && <ActionDialog title="AI provider settings" busy={saveCfg.busy} close={() => setOpenCfg(false)}
      actions={<>
        {cfg.data?.configured && <Button disabled={saveCfg.busy} onClick={() => void clearConfig()}>Disconnect</Button>}
        <Button appearance="primary" disabled={saveCfg.busy} onClick={() => void submitConfig()}>Save settings</Button>
      </>}>
      <Choice list label="AI service" value={provider} onChange={changeProvider} options={Object.entries(presets).map(([value, p]) => ({ value, label: p.label }))} />
      {preset?.note && <p className="muted small">{preset.note}</p>}
      {content2()}
      {saveCfg.note}
    </ActionDialog>}
  </>;
}
