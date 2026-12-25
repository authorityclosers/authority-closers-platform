"use client";

// For the platform control admin: connect one provider; primary action: Save key.
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { send } from "../lib/client-api";
import { Button, Panel } from "../ui/kit";
import type { AiControlData, AiFeature, AiTarget } from "./ai-control-data";
import styles from "./ai-control.module.css";

const KINDS = [
  ["anthropic", "Anthropic / Claude"],
  ["openai", "OpenAI"],
  ["gemini", "Google Gemini"],
  ["xai", "xAI / Grok"],
  ["deepgram", "Deepgram"],
  ["elevenlabs", "ElevenLabs"],
  ["openai_compatible", "OpenAI-compatible"],
];
const PRESETS = [
  ["custom", "Custom", ""],
  ["openrouter", "OpenRouter", "https://openrouter.ai/api/v1"],
  ["groq", "Groq", "https://api.groq.com/openai/v1"],
  ["mistral", "Mistral", "https://api.mistral.ai/v1"],
  ["deepseek", "DeepSeek", "https://api.deepseek.com"],
];

export function AiControl({ data, tab }: { data: AiControlData; tab: string }) {
  const router = useRouter();
  const [kind, setKind] = useState("anthropic");
  const [provider, setProvider] = useState("anthropic");
  const [url, setUrl] = useState("");
  const key = useRef<HTMLInputElement>(null);
  const [model, setModel] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [message, setMessage] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);

  const invalidate = () => setReceipt("");
  const changeKind = (value: string) => {
    setKind(value);
    setProvider(value === "openai_compatible" ? "custom" : value);
    setUrl("");
    setModel(
      value === "deepgram"
        ? "nova-3"
        : value === "elevenlabs"
          ? "scribe_v2"
          : "",
    );
    setModels([]);
    invalidate();
    if (key.current) key.current.value = "";
  };
  const execute = async (action: "discover" | "test" | "save") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    const result = await send<{
      models?: string[] | null;
      receipt?: string;
    }>(
      "POST",
      `/v1/admin/providers/control/${action}`,
      {
        kind,
        provider,
        base_url: url,
        key: key.current?.value ?? "",
        model,
        models,
        receipt,
      },
      null,
    );
    setBusy(false);
    inFlight.current = false;
    if (!result.ok) {
      setMessage(result.message);
      if (action !== "discover") invalidate();
      return;
    }
    if (action === "discover") {
      const listed = result.data.models ?? [];
      setModels(listed);
      setModel(listed[0] ?? "");
      invalidate();
      setMessage(
        listed.length
          ? `${listed.length} models found. Choose one and test the key.`
          : "Enter a model name, then test the key.",
      );
    } else if (action === "test") {
      setReceipt(result.data.receipt ?? "");
      setMessage("Connection works. Save this key within five minutes.");
    } else {
      if (key.current) key.current.value = "";
      invalidate();
      setMessage(
        "Key saved. Only its last four characters are kept on this page.",
      );
      router.refresh();
    }
  };
  const remove = async (name: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const result = await send(
      "POST",
      "/v1/admin/providers/control/remove",
      { provider: name },
      null,
    );
    setBusy(false);
    inFlight.current = false;
    setRemoving(null);
    setMessage(
      result.ok
        ? "Key disabled. Routes using it will stop until updated."
        : result.message,
    );
    if (result.ok) router.refresh();
  };

  if (data.available === false)
    return (
      <Panel title="AI settings unavailable">
        <p>
          The server could not supply AI settings. Retry after the server is
          updated.
        </p>
        <Button onClick={() => router.refresh()}>Retry</Button>
      </Panel>
    );

  return (
    <div className={styles.area}>
      <p>
        AI keys in <strong>{data.environment}</strong>. Verified platform
        control accounts only.
      </p>
      {tab === "hub" ? (
        <>
          <Panel title="Connect a provider">
            <p>
              Paste a key, choose a model, test it, then save. A connection test
              sends a short synthetic request and may incur provider charges.
              Speech tests send a quarter-second of generated silence.
            </p>
            {!data.sealing ? (
              <p>
                Key storage is unavailable in this environment. Configure its
                platform encryption key before saving.
              </p>
            ) : null}
            <fieldset className={styles.form} disabled={busy || !data.sealing}>
              <label>
                Provider
                <select
                  value={kind}
                  onChange={(e) => changeKind(e.target.value)}
                >
                  {KINDS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {kind === "openai_compatible" ? (
                <>
                  <label>
                    Preset
                    <select
                      onChange={(e) => {
                        const preset = PRESETS.find(
                          ([id]) => id === e.target.value,
                        )!;
                        setProvider(preset[0]);
                        setUrl(preset[2]);
                        invalidate();
                      }}
                    >
                      {PRESETS.map(([id, label]) => (
                        <option value={id} key={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Connection name
                    <input
                      value={provider}
                      maxLength={32}
                      onChange={(e) => {
                        setProvider(e.target.value);
                        invalidate();
                      }}
                      placeholder="my-provider"
                    />
                  </label>
                  <label>
                    API base URL
                    <input
                      type="url"
                      value={url}
                      onChange={(e) => {
                        setUrl(e.target.value);
                        invalidate();
                      }}
                      placeholder="https://api.example.com/v1"
                    />
                  </label>
                </>
              ) : null}
              <label>
                API key
                <input
                  ref={key}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="none"
                  onChange={invalidate}
                  maxLength={512}
                />
              </label>
              <div>
                <Button
                  onClick={() => void execute("discover")}
                  disabled={busy || !data.sealing}
                >
                  Find models
                </Button>
              </div>
              <label>
                Model
                <input
                  list="ai-models"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    invalidate();
                  }}
                  placeholder="Choose or enter a model"
                  maxLength={128}
                />
              </label>
              <datalist id="ai-models">
                {models.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
              <div className={styles.actions}>
                <Button
                  onClick={() => void execute("test")}
                  disabled={busy || !model || !data.sealing}
                >
                  Test connection
                </Button>
                <Button
                  variant="primary"
                  onClick={() => void execute("save")}
                  disabled={busy || !receipt || !data.sealing}
                >
                  Save key
                </Button>
              </div>
            </fieldset>
          </Panel>
          <Panel title="Saved providers">
            {!data.connections.length ? (
              <p>No providers saved here. Connect your first provider above.</p>
            ) : (
              <ul className={styles.rows}>
                {data.connections.map((c) => (
                  <li key={c.id}>
                    <div>
                      <strong>{c.provider}</strong>
                      <p>
                        Key ending {c.hint} ·{" "}
                        {c.tested ? "Tested" : "Not tested"}
                        {c.legacy ? " · Previous storage format" : ""}
                      </p>
                    </div>
                    {removing === c.provider ? (
                      <div className={styles.actions}>
                        <span>Disable this key?</span>
                        <Button
                          onClick={() => void remove(c.provider)}
                          disabled={busy}
                        >
                          Disable key
                        </Button>
                        <Button onClick={() => setRemoving(null)}>
                          Keep key
                        </Button>
                      </div>
                    ) : (
                      <Button onClick={() => setRemoving(c.provider)}>
                        Disable
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      ) : tab === "models" ? (
        <Panel title="Available models">
          <p>
            These models came from provider discovery or manual entry during
            connection setup. To add a model or refresh a list, test and save
            the provider again.
          </p>
          {!data.connections.length ? (
            <p>Connect a provider to list its models.</p>
          ) : (
            data.connections.map((c) => (
              <section key={c.id}>
                <h3>{c.provider}</h3>
                {c.models.length ? (
                  <ul className={styles.models}>
                    {c.models.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                ) : (
                  <p>No models saved. Test the provider to discover them.</p>
                )}
              </section>
            ))
          )}
        </Panel>
      ) : tab === "routing" ? (
        <Panel title="Feature routing">
          <p>
            Choose a tested provider and model for Call analysis or Ask Dipak.
            Save the route, then test it with synthetic data. With no choice,
            each feature keeps its current defaults.
          </p>
          <div className={styles.routes}>
            {data.features.map((feature) => (
              <RouteEditor
                key={`${feature.id}-${feature.revision}`}
                feature={feature}
                data={data}
                onMessage={setMessage}
              />
            ))}
          </div>
        </Panel>
      ) : (
        <Panel title="Usage in the last 30 days">
          <p>
            New router attempts, by provider, feature and UTC day. Estimates are
            separate from invoices. Missing prices or usage show as unknown.
            Existing feature receipts remain in <a href="/ai-spend">AI spend</a>
            .
          </p>
          {!data.usage.length ? (
            <p>
              No router attempts recorded. Existing usage is available in AI
              spend.
            </p>
          ) : (
            <ul className={styles.rows}>
              {data.usage.map((u) => (
                <li key={`${u.day}-${u.connection_id}-${u.feature}`}>
                  <div>
                    <strong>
                      {u.provider ??
                        data.connections.find((c) => c.id === u.connection_id)
                          ?.provider ??
                        "Retired provider"}{" "}
                      ·{" "}
                      {data.features.find((f) => f.id === u.feature)?.name ??
                        u.feature}
                    </strong>
                    <p>
                      {u.day} · {u.attempts} attempts ·{" "}
                      {u.input_tokens ?? "Unknown"} input tokens ·{" "}
                      {u.output_tokens ?? "Unknown"} output tokens
                    </p>
                  </div>
                  <span>
                    {u.cost_usd === null
                      ? "Cost unknown"
                      : `Estimated $${u.cost_usd}`}
                    {u.unknown_cost ? ` · ${u.unknown_cost} unpriced` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
      {message ? (
        <div className={styles.notice} role="status">
          <span>{message}</span>
          <button onClick={() => setMessage("")} aria-label="Dismiss notice">
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}

function RouteEditor({
  feature,
  data,
  onMessage,
}: {
  feature: AiFeature;
  data: AiControlData;
  onMessage: (value: string) => void;
}) {
  const router = useRouter();
  const [targets, setTargets] = useState<AiTarget[]>(feature.targets);
  const [revision, setRevision] = useState(feature.revision);
  const [saved, setSaved] = useState(feature.targets);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const selectable = feature.selectable === true;
  const target = targets[0];
  const connections = data.connections.filter(
    (c) =>
      c.tested &&
      ["anthropic", "openai", "gemini", "xai", "openai_compatible"].includes(
        c.kind ?? "",
      ),
  );
  const selected = connections.find((c) => c.id === target?.connection_id);
  const dirty = JSON.stringify(targets) !== JSON.stringify(saved);
  const valid = !targets.length || !!selected?.models.includes(target.model);
  const execute = async (action: "route" | "feature_test") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const result = await send<{ revision: number }>(
      "POST",
      `/v1/admin/providers/control/${action}`,
      { feature: feature.id, expected_revision: revision, targets },
      null,
    );
    inFlight.current = false;
    setBusy(false);
    if (!result.ok) {
      onMessage(result.message);
      return;
    }
    if (action === "route") {
      setRevision(result.data.revision);
      setSaved(targets);
      onMessage(
        targets.length
          ? "Route saved. New requests use this provider and model."
          : "Default restored. New requests use the current feature defaults.",
      );
      router.refresh();
    } else {
      onMessage(
        "Feature test passed with synthetic data using the saved provider and model.",
      );
      router.refresh();
    }
  };
  return (
    <section className={styles.route}>
      <h3>{feature.name}</h3>
      {!selectable ? (
        <p>Uses default.</p>
      ) : (
        <>
          <p>
            {feature.id === "ask_dipak"
              ? "Default: the AI it has today, else Dipak’s lessons. With Claude chosen, Haiku answers and Sonnet takes the hard questions if the key has it. Questions about calls stay with the default. Claude stops by itself at its total budget."
              : "Extracts call details and follow-ups. Transcription and report scoring use their defaults."}
          </p>
          <fieldset className={styles.form} disabled={busy}>
            <label>
              Provider for {feature.name}
              <select
                aria-label={`Provider for ${feature.name}`}
                value={target?.connection_id ?? ""}
                onChange={(e) => {
                  const connection = connections.find(
                    (c) => c.id === e.target.value,
                  );
                  setTargets(
                    connection
                      ? [
                          {
                            connection_id: connection.id,
                            model: connection.models[0] ?? "",
                          },
                        ]
                      : [],
                  );
                }}
              >
                <option value="">Uses default</option>
                {target && !selected ? (
                  <option value={target.connection_id}>
                    Unavailable provider — choose another
                  </option>
                ) : null}
                {connections.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.provider}
                  </option>
                ))}
              </select>
            </label>
            {target ? (
              <label>
                Model for {feature.name}
                <select
                  aria-label={`Model for ${feature.name}`}
                  value={target.model}
                  onChange={(e) =>
                    setTargets([{ ...target, model: e.target.value }])
                  }
                >
                  {(selected?.models ?? []).map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {!connections.length ? (
              <p>Test and save a text provider key first.</p>
            ) : null}
            <div className={styles.actions}>
              <Button
                onClick={() => void execute("route")}
                disabled={busy || !dirty || !valid}
              >
                Save route
              </Button>
              <Button
                onClick={() => void execute("feature_test")}
                disabled={busy || dirty || !targets.length || !valid}
              >
                Test this feature
              </Button>
            </div>
          </fieldset>
          <p>
            Feature tests send synthetic data and may incur provider charges.
          </p>
        </>
      )}
    </section>
  );
}
