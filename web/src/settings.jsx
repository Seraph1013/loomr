import { tr } from "../../core/i18n.js";
import { chooseLang, langChoice } from "./lang.js";
import { For, Show, createSignal, onSettled } from "solid-js";
import { RotateCw, X } from "./icons.jsx";
import { Modal, ScrollArea, Select, cn } from "./ui.jsx";
import { api } from "./data.js";

const PROVIDER_LABEL = { off: tr("Off"), "gemini-decision-2": "Google \u00b7 gemini-decision-2", jev: "Jev", "jev-omni": "Jev-Omni", custom: tr("Custom") };
const PROFILE_COLUMNS = [[tr("Profile"), "w-[18%]"], [tr("Engine"), "w-[14%]"], [tr("Model"), "w-[22%]"], [tr("Effort"), "w-[14%]"], [tr("When"), "w-[32%]"]];
const launchName = ({ agent, model, effort }) => agent + (model || effort ? ":" + (model ?? "") : "") + (effort ? ":" + effort : "");
const at = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toTimeString().slice(0, 5); };
const plural = (n, one) => n + " " + one + (n === 1 ? "" : "s");
const pruned = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ""));
const rawOf = (v) => JSON.stringify({
  lead: pruned(v.lead), worker: pruned(v.worker), workers: v.workers.map(pruned),
  auto: { wip: v.auto.wip, l0: v.auto.l0.map(launchName), l1: v.auto.l1.map(launchName) },
  decision: pruned({ ...v.decision, status: null }),
}, null, 2);

const decisionStatus = (s) => {
  if (s.active) return { tone: "green", text: tr("Active · ") + s.model };
  if (!s.provider || s.provider === "off") return { tone: "off", text: s.from === "LOOMR_DECISION_PROVIDER" ? tr("Off by LOOMR_DECISION_PROVIDER") : tr("Off") };
  if (s.keyEnv && !s.keySet && s.reason === s.keyEnv + tr(" is not set")) return { tone: "red", text: tr("Missing ") + s.keyEnv };
  return { tone: "red", text: s.reason };
};

const Code = (p) => <code data-settings-value class="rounded-md bg-fill px-1.5 py-px font-mono text-[11.5px] leading-[1.7] text-ink [overflow-wrap:anywhere]">{p.children}</code>;
const Unset = (p) => <span data-settings-unset class="text-ink-3">{p.children}</span>;
const Value = (p) => <Show when={p.value} fallback={<Unset>{p.unset}</Unset>}><Code>{p.value}</Code></Show>;
const Chips = (p) => (
  <Show when={p.list.length} fallback={<Unset>{p.empty}</Unset>}>
    <span class="flex min-w-0 flex-wrap gap-1.5"><For each={p.list}>{(x) => <Code>{x}</Code>}</For></span>
  </Show>
);
const Alert = (p) => (
  <Show when={p.text}>
    <p data-settings-error={p.name} role="alert" class="flex min-w-0 items-start gap-1.5 text-[12.5px] leading-snug text-ink">
      <span class="dot red mt-1.5" /><span class="min-w-0 [overflow-wrap:anywhere]">{p.text}</span>
    </p>
  </Show>
);
const Section = (p) => (
  <section data-settings-section={p.name} aria-labelledby={"settings-h-" + p.name} class="flex min-w-0 flex-col gap-2 border-t pt-5 first:border-t-0 first:pt-0">
    <div class="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 id={"settings-h-" + p.name} class="flex min-w-0 items-baseline gap-2 text-[14px] font-[620] tracking-tight text-ink">
        <span aria-hidden="true" class="font-mono text-[12px] font-normal text-ink-4">##</span><span class="min-w-0">{p.title}</span>
      </h3>
      {p.aside}
    </div>
    <Show when={p.hint}><p class="text-[12.5px] leading-relaxed text-ink-3">{p.hint}</p></Show>
    {p.children}
  </section>
);
const Fields = (p) => <dl class="flex min-w-0 flex-col">{p.children}</dl>;
const Field = (p) => (
  <div data-settings-field={p.name} class="grid min-w-0 grid-cols-[8.5rem_minmax(0,1fr)] items-baseline gap-x-3 border-b border-dashed py-1.5 last:border-b-0 max-sm:grid-cols-[6.25rem_minmax(0,1fr)]">
    <dt class="min-w-0 text-[12.5px] text-ink-3">{p.label}</dt>
    <dd class="min-w-0 text-[13px] text-ink [overflow-wrap:anywhere]">{p.children}</dd>
  </div>
);
const Role = (p) => (
  <Section name={p.name} title={p.title} hint={p.hint}>
    <Fields>
      <Field name="agent" label={tr("Agent")}><Value value={p.role.agent} unset="Auto" /></Field>
      <Field name="model" label={tr("Model")}><Value value={p.role.model} unset={tr("Default")} /></Field>
      <Field name="effort" label={tr("Effort")}><Value value={p.role.effort} unset={tr("Default")} /></Field>
    </Fields>
  </Section>
);
const Profiles = (p) => (
  <table data-settings-profiles class="w-full min-w-0 table-fixed border-collapse text-left text-[12.5px] max-sm:block">
    <colgroup class="max-sm:hidden"><For each={PROFILE_COLUMNS}>{([, w]) => <col class={w} />}</For></colgroup>
    <thead class="max-sm:hidden">
      <tr class="border-b-2 border-border-strong"><For each={PROFILE_COLUMNS}>{([c]) => <th scope="col" class="py-1.5 pr-3 font-[560] text-ink-3 last:pr-0">{c}</th>}</For></tr>
    </thead>
    <tbody class="max-sm:block">
      <For each={p.list}>{(w) => {
        const cells = [[tr("Profile"), <Code>{w.name}</Code>], [tr("Engine"), <Code>{w.agent}</Code>], [tr("Model"), <Value value={w.model} unset={tr("Default")} />],
          [tr("Effort"), <Value value={w.effort} unset={tr("Default")} />], [tr("When"), <Show when={w.when} fallback={<Unset>{"\u2014"}</Unset>}><span class="text-ink-2">{w.when}</span></Show>]];
        return (
          <tr data-settings-profile={w.name} class="border-b last:border-b-0 max-sm:flex max-sm:flex-col max-sm:gap-1 max-sm:py-2">
            <For each={cells}>{([label, cell]) => (
              <td data-label={label} class="min-w-0 py-1.5 pr-3 align-baseline [overflow-wrap:anywhere] last:pr-0 max-sm:flex max-sm:items-baseline max-sm:gap-3 max-sm:p-0 max-sm:before:w-[5.25rem] max-sm:before:shrink-0 max-sm:before:text-ink-3 max-sm:before:content-[attr(data-label)]">
                <span class="min-w-0">{cell}</span>
              </td>
            )}</For>
          </tr>
        );
      }}</For>
    </tbody>
  </table>
);

function Doc(props) {
  const [view, setView] = createSignal(null), [loadError, setLoadError] = createSignal("");
  const [catalog, setCatalog] = createSignal(null), [catalogError, setCatalogError] = createSignal(""), [refreshing, setRefreshing] = createSignal(false);
  const readConfig = () => api("/api/config").then((v) => { setView(v); setLoadError(""); }, (err) => setLoadError(err.message));
  const readModels = (refresh) => api("/api/models" + (refresh ? "?refresh=1" : "")).then((c) => { setCatalog(c); setCatalogError(""); }, (err) => setCatalogError(err.message));
  const refresh = async () => {
    if (refreshing()) return;
    setRefreshing(true);
    await Promise.all([readConfig(), readModels(true)]);
    setRefreshing(false);
  };
  onSettled(() => { readConfig(); readModels(false); });
  const modelsOf = (a) => catalog()?.models?.[a] ?? [];
  const modelCount = () => Object.values(catalog()?.models ?? {}).reduce((n, l) => n + l.length, 0);
  const installed = (a) => (view()?.installed ?? []).includes(a);
  const unboxed = (list) => { const box = view()?.boxed; return box ? [...new Set(list.filter((a) => a && !box.includes(a)))] : []; };
  const refused = (list) => { const bad = unboxed(list); return bad.length ? tr("{0} cannot run isolated on Windows, so Loomr refuses to dispatch to it. Only claude and agy work as isolated workers.", bad.join(tr(", "))) : ""; };

  const Decision = () => {
    const d = () => view().decision, s = () => d().status, on = () => s().provider && s().provider !== "off";
    const status = () => decisionStatus(s());
    const optional = () => view().decisionProviders.find((x) => x.name === s().provider)?.keyOptional;
    return (
      <Section name="decision" title={tr("Decision model")} hint={tr("An optional cheap classifier: with both tiers set, a dispatch --launch without --model asks it light or heavy and takes that tier's model. Its API key stays in the server's environment.")}
        aside={<span data-settings-decision-status={status().tone} class="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-fill px-2 py-0.5 text-[11.5px] font-[560] text-ink-2">
          <span class={cn("dot", status().tone !== "off" && status().tone)} /><span class="min-w-0 [overflow-wrap:anywhere]">{status().text}</span></span>}>
        <Fields>
          <Field name="provider" label={tr("Provider")}><Show when={on()} fallback={<Unset>{tr("Off")}</Unset>}><Code>{s().provider}</Code><Show when={PROVIDER_LABEL[s().provider] && PROVIDER_LABEL[s().provider] !== s().provider}>{" "}<span class="text-[12px] text-ink-3">{PROVIDER_LABEL[s().provider]}</span></Show></Show></Field>
          <Show when={on()}>
            <Field name="model" label={tr("Model")}><Value value={d().model ?? s().model} unset={tr("Default")} /></Field>
            <Field name="base_url" label={tr("Base URL")}><Value value={d().base_url ?? s().base_url} unset="Unset" /></Field>
            <Field name="api_format" label={tr("Format")}><Value value={d().api_format ?? s().api_format} unset="From the URL" /></Field>
            <Field name="key" label={tr("API key")}><Show when={s().keyEnv} fallback={<Unset>{tr("None needed")}</Unset>}><Code>{s().keyEnv}</Code>{" "}<span class="text-[12px] text-ink-3">{s().keySet ? tr("set in the server's environment") : optional() ? tr("not set, optional") : tr("not set")}</span></Show></Field>
          </Show>
          <Show when={on() || d().light_model || d().heavy_model}>
            <Field name="light_model" label={tr("Light model")}><Value value={d().light_model} unset="Unset" /></Field>
            <Field name="heavy_model" label={tr("Heavy model")}><Value value={d().heavy_model} unset="Unset" /></Field>
          </Show>
        </Fields>
      </Section>
    );
  };

  return (
    <Modal open onClose={props.onClose} label={tr("Settings")} overlay="bg-black/30"
      class="top-1/2 left-1/2 flex max-h-[min(820px,90dvh)] w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-card shadow-[var(--shadow-pop)] animate-in fade-in-0 zoom-in-95 max-lg:top-[max(0.75rem,env(safe-area-inset-top))] max-lg:translate-y-0">
    <div data-settings data-loaded={view() ? "" : undefined} class="flex min-h-0 flex-col">
      <header class="flex shrink-0 flex-col gap-1 pt-4 pr-3 pb-3 pl-5">
        <div class="flex min-w-0 items-center gap-1.5">
          <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <h2 class="text-[15px] font-semibold tracking-tight">{tr("Settings")}</h2>
            <span data-settings-readonly class="rounded-full bg-fill px-2 py-px text-[11px] font-[560] text-ink-3">{tr("Read-only")}</span>
          </div>
          <button type="button" data-settings-refresh aria-label={tr("Refresh")} title={tr("Refresh · read the config file and the agent CLIs' models again")} disabled={refreshing()} onClick={refresh} class="icon-btn shrink-0 max-lg:size-10">
            <RotateCw class={cn(refreshing() && "animate-spin")} />
          </button>
          {props.theme?.()}
          <button type="button" aria-label={tr("Close")} title={tr("Close")} onClick={props.onClose} class="icon-btn shrink-0 max-lg:size-10"><X /></button>
        </div>
        <p data-settings-path class="min-w-0 pr-2 font-mono text-[11.5px] leading-snug text-ink-3 [overflow-wrap:anywhere]">{view()?.path ?? "\u00a0"}</p>
      </header>
      <div data-settings-callout class="mx-5 mb-4 flex min-w-0 shrink-0 items-center gap-3 rounded-xl bg-subtle py-2.5 pr-2.5 pl-3.5 max-sm:flex-col max-sm:items-stretch">
        <p class="min-w-0 flex-1 text-[12.5px] leading-snug text-ink-2">
          {tr("Read-only live view of your config. Click")}{" "}<b class="font-[600] text-ink">{tr("Edit with Lead")}</b>{" "}{tr("to change anything in natural language")}{" "}{"\u2014"}{" "}{tr("Lead validates and writes via")}{" "}<code class="font-mono text-[11.5px] text-ink">loomr config apply</code>.
        </p>
        <button type="button" data-settings-lead class="confirm ml-0! shrink-0 max-lg:h-10" onClick={() => props.onLead?.()}>{tr("Edit with Lead")}</button>
      </div>
      <Show when={view()} fallback={<div class="px-5 pb-6"><Show when={loadError()} fallback={<p class="text-[13px] text-ink-3">{tr("Loading")}{"\u2026"}</p>}><Alert name="load" text={tr("Could not read the config · ") + loadError()} /></Show></div>}>
        <ScrollArea class="flex flex-col gap-5 px-5 pb-6">
          <Show when={loadError()}><Alert name="load" text={tr("Could not read the config again · ") + loadError()} /></Show>
          <Role name="lead" title={tr("Lead")} role={view().lead} hint={tr("The agent loomr lead starts. Auto takes the first agent CLI on PATH; a flag or an environment variable still wins.")} />
          <Role name="worker" title={tr("Worker (default)")} role={view().worker} hint={tr("The agent a dispatch --launch starts, unless the dispatch names one or a profile.")} />
          <Alert name="worker-boxed" text={refused([view().worker.agent ?? view().workerNow])} />
          <Section name="workers" title={tr("Worker profiles")} hint={view().workers.length ? tr("post|dispatch --launch --worker <name> takes a profile's engine, model and effort; a flag still overrides each.") : ""}>
            <Show when={view().workers.length} fallback={<p data-settings-profiles-empty class="text-[12.5px] text-ink-3">{tr("No profiles: every launch takes the Worker above.")}</p>}>
              <Profiles list={view().workers} />
              <Alert name="workers-boxed" text={refused(view().workers.map((w) => w.agent))} />
            </Show>
          </Section>
          <Section name="auto" title={tr("Autonomous fleet")} hint={tr("What the reconciler launches for a goal of each tier. Defaults: wip ") + view().defaults.wip + " \u00b7 L0 " + view().defaults.l0.map(launchName).join(tr(", ")) + " \u00b7 L1 " + view().defaults.l1.map(launchName).join(tr(", ")) + "."}>
            <Fields>
              <Field name="wip" label={tr("WIP limit")}><Code>{String(view().auto.wip)}</Code>{" "}<span class="text-[12px] text-ink-3">{tr("concurrent goals per repo")}</span></Field>
              <Field name="l0" label={tr("L0 · fast path")}><Chips list={view().auto.l0.map(launchName)} empty={tr("No entries: an L0 goal launches nothing")} /></Field>
              <Field name="l1" label={tr("L1 · model race")}><Chips list={view().auto.l1.map(launchName)} empty={tr("No entries: an L1 goal launches nothing")} /></Field>
            </Fields>
            <Alert name="auto-boxed" text={refused([...view().auto.l0, ...view().auto.l1].map((e) => e.agent))} />
            <Alert name="auto" text={view().autoProblem ? tr("The file's auto section cannot run, so the defaults stand in: ") + view().autoProblem : ""} />
          </Section>
          <Decision />
          <Section name="clis" title={tr("Installed CLIs & live models")}
            aside={<span data-settings-installed class="text-[12px] text-ink-3">{view().installed.length ? tr("On PATH: ") + view().installed.join(tr(", ")) : tr("No agent CLI on PATH")}</span>}>
            <ul class="flex min-w-0 flex-col">
              <For each={view().agents}>{(a) => (
                <li data-settings-cli={a} data-installed={installed(a) ? "" : undefined} class="flex min-w-0 items-baseline gap-2 border-b border-dashed py-1.5 last:border-b-0" title={catalog()?.sources?.[a] ?? ""}>
                  <span class={cn("dot self-center", installed(a) ? "green" : "hollow")} />
                  <Code>{a}</Code>
                  <span class="min-w-0 text-[12.5px] text-ink-3 [overflow-wrap:anywhere]">{(installed(a) ? tr("on PATH") : tr("not on PATH")) + " \u00b7 " + (catalog() ? plural(modelsOf(a).length, tr("live model")) : catalogError() ? tr("no model list") : "\u2026")}</span>
                </li>
              )}</For>
            </ul>
            <Show when={view().boxed}><p data-settings-boxed class="text-[12.5px] leading-relaxed text-ink-3">{tr("As isolated workers on Windows: claude and agy. codex, pi and droid work as a Lead only.")}</p></Show>
            <p data-settings-catalog-status class="text-[12px] text-ink-3 [overflow-wrap:anywhere]">
              {catalog() ? plural(modelCount(), tr("live model")) + tr(" from the agent CLIs · ") + at(catalog().fetchedAt)
                : catalogError() ? tr("Model lists unavailable · ") + catalogError() : tr("Asking the agent CLIs for their models…")}
            </p>
          </Section>
          <Section name="language" title={tr("Language")}>
            <Select label={tr("Language")} value={langChoice()} onChange={chooseLang} options={[{ value: "auto", label: tr("Follow the browser") }, { value: "zh", label: "\u4e2d\u6587" }, { value: "en", label: "English" }]} />
          </Section>
          <Section name="raw" title={tr("Raw config")}>
            <details data-settings-raw class="group min-w-0">
              <summary tabindex="0" class="w-fit cursor-pointer rounded-md text-[12.5px] font-[560] text-ink-2 outline-none select-none hover:text-ink focus-visible:ring-2 focus-visible:ring-foreground/[0.08]">
                {tr("Show the JSON, in the shape loomr config apply takes")}
              </summary>
              <pre class="mt-2 min-w-0 rounded-xl bg-fill p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]"><code>{rawOf(view())}</code></pre>
            </details>
          </Section>
        </ScrollArea>
      </Show>
    </div>
    </Modal>
  );
}

export const SettingsSheet = (props) => <Show when={props.open}><Doc onClose={props.onClose} onLead={props.onLead} theme={props.theme} /></Show>;
