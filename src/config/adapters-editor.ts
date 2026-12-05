import { isDeepStrictEqual } from "node:util";
import {
  ConfirmRoute,
  isPlainRecord,
  SelectRoute,
  TextInputRoute,
  type DialogRouteComponent,
  type SelectRouteOption,
  type SelectRouteOptions,
  type SettingsScope,
  type TextInputRouteOptions,
} from "pi-extension-settings-tui";
import { workspaceRelativePatternProblem } from "../discovery/paths.js";
import { adapterNameProblem as describeAdapterName } from "./schema.js";

/** The two documented adapter channels. */
export const ADAPTER_CHANNELS = ["global", "local"] as const;

export type AdapterChannel = (typeof ADAPTER_CHANNELS)[number];

/** One adapter's channel values. `null` disables the channel for its layer. */
export interface AdapterChannels {
  readonly global?: string | null;
  readonly local?: string | null;
}

/** The `skills.adapters` map: one literal object key per adapter name. */
export type AdapterMap = Record<string, AdapterChannels>;

/**
 * Copies the adapter map into the editor's own state. An adapter declared as
 * `null` disables both channels, so it becomes two explicit nulls, and entries
 * whose name or shape the editor cannot edit are carried through unchanged so a
 * save never destroys configuration it did not understand.
 */
export function cloneAdapterMap(raw: unknown): AdapterMap {
  if (!isPlainRecord(raw)) {
    return {};
  }
  const entries: Array<[string, AdapterChannels]> = [];
  for (const [name, adapter] of Object.entries(raw)) {
    if (adapter === null) {
      entries.push([name, { global: null, local: null }]);
      continue;
    }
    if (!isPlainRecord(adapter)) {
      continue;
    }
    entries.push([name, structuredClone(adapter) as AdapterChannels]);
  }
  return Object.fromEntries(entries);
}

/** True when the value can be stored as an adapter map. */
export function adapterMapProblem(raw: unknown): string | null {
  if (!isPlainRecord(raw)) {
    return "Adapters must be an object mapping names to channel objects.";
  }
  for (const [name, adapter] of Object.entries(raw)) {
    if (adapter !== null && !isPlainRecord(adapter)) {
      return `Adapter "${name}" must be an object or null.`;
    }
  }
  return null;
}

/** Declarable adapter names in stable order. Other entries stay untouched. */
export function adapterNames(map: AdapterMap): string[] {
  return Object.keys(map)
    .filter((name) => describeAdapterName(name) === null)
    .sort();
}

/** Compact configured-count summary rendered on the `Adapters` settings row. */
export function adapterMapSummary(map: AdapterMap): string {
  const names = adapterNames(map);
  if (names.length === 0) {
    return "None declared";
  }
  const label = names.length === 1 ? "1 adapter" : `${names.length} adapters`;
  return `${label} (${names.join(", ")})`;
}

/** Why a new adapter name cannot be added, or null when it can. */
export function adapterNameProblem(name: string, map: AdapterMap): string | null {
  const trimmed = name.trim();
  const problem = describeAdapterName(trimmed);
  if (problem !== null) {
    return problem;
  }
  if (Object.hasOwn(map, trimmed)) {
    return `Adapter "${trimmed}" already exists.`;
  }
  return null;
}

/** Why a typed channel value cannot be stored, or null when it can. */
export function adapterChannelValueProblem(channel: AdapterChannel, raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.includes("\0")) {
    return "must not contain NUL bytes";
  }
  return channel === "local" ? workspaceRelativePatternProblem(trimmed) : null;
}

/** Adds an empty adapter entry; a duplicate name leaves the map unchanged. */
export function addAdapterEntry(map: AdapterMap, name: string): AdapterMap {
  const trimmed = name.trim();
  const next = cloneAdapterMap(map);
  if (trimmed.length === 0 || Object.hasOwn(next, trimmed)) {
    return next;
  }
  return { ...next, [trimmed]: {} };
}

export function removeAdapterEntry(map: AdapterMap, name: string): AdapterMap {
  return Object.fromEntries(Object.entries(map).filter(([key]) => key !== name));
}

/** Stores a channel value; blank input stores an explicit `null` disable. */
export function setAdapterChannel(
  map: AdapterMap,
  name: string,
  channel: AdapterChannel,
  raw: string,
): AdapterMap {
  const trimmed = raw.trim();
  return withChannel(map, name, channel, trimmed.length === 0 ? null : trimmed);
}

/** Disables one channel with an explicit `null`. */
export function clearAdapterChannel(
  map: AdapterMap,
  name: string,
  channel: AdapterChannel,
): AdapterMap {
  return withChannel(map, name, channel, null);
}

/** Drops one channel so the next lower layer applies again. */
export function removeAdapterChannel(
  map: AdapterMap,
  name: string,
  channel: AdapterChannel,
): AdapterMap {
  const current = map[name] ?? {};
  const channels = Object.fromEntries(
    Object.entries(current).filter(([key]) => key !== channel),
  ) as AdapterChannels;
  return { ...cloneAdapterMap(map), [name]: channels };
}

/** True when this channel differs from the value the current layer inherits. */
export function isAdapterChannelOverridden(
  map: AdapterMap,
  name: string,
  channel: AdapterChannel,
  baseline: AdapterMap,
): boolean {
  return !isDeepStrictEqual(map[name]?.[channel] ?? null, baseline[name]?.[channel] ?? null);
}

/** Restores one channel to its inherited value, or drops it when none exists. */
export function restoreAdapterChannel(
  map: AdapterMap,
  name: string,
  channel: AdapterChannel,
  baseline: AdapterMap,
): AdapterMap {
  const inherited = baseline[name]?.[channel];
  return inherited === undefined
    ? removeAdapterChannel(map, name, channel)
    : withChannel(map, name, channel, inherited);
}

/** Restores every channel of one adapter, dropping entries that end up empty. */
export function restoreAdapterEntry(
  map: AdapterMap,
  name: string,
  baseline: AdapterMap,
): AdapterMap {
  let next = map;
  for (const channel of ADAPTER_CHANNELS) {
    next = restoreAdapterChannel(next, name, channel, baseline);
  }
  const entry = next[name];
  return entry !== undefined && Object.keys(entry).length === 0
    ? removeAdapterEntry(next, name)
    : next;
}

/** Layers override channel values on top of inherited ones. */
export function mergeAdapterMaps(base: AdapterMap, override: AdapterMap): AdapterMap {
  const names = new Set([...Object.keys(base), ...Object.keys(override)]);
  return Object.fromEntries(
    [...names].map((name) => [name, { ...(base[name] ?? {}), ...(override[name] ?? {}) }]),
  );
}

/**
 * The channels of `effective` that differ from `base`. Used to store a project
 * layer as overrides only, so omitted channels keep inheriting.
 */
export function adapterMapDelta(effective: AdapterMap, base: AdapterMap): AdapterMap {
  const entries: Array<[string, AdapterChannels]> = [];
  for (const [name, channels] of Object.entries(effective)) {
    const inherited = (base[name] ?? {}) as Record<string, unknown>;
    const overrides: Record<string, unknown> = {};
    for (const [channel, value] of Object.entries(channels as Record<string, unknown>)) {
      if (!isDeepStrictEqual(value ?? null, inherited[channel] ?? null)) {
        overrides[channel] = value ?? null;
      }
    }
    if (Object.keys(overrides).length > 0) {
      entries.push([name, overrides as AdapterChannels]);
    }
  }
  return Object.fromEntries(entries);
}

function withChannel(
  map: AdapterMap,
  name: string,
  channel: AdapterChannel,
  value: string | null,
): AdapterMap {
  return { ...cloneAdapterMap(map), [name]: { ...(map[name] ?? {}), [channel]: value } };
}

/** Dependencies the nested route needs from the settings dialog. */
export interface AdapterEditorRouteOptions {
  readonly value: AdapterMap;
  /** Inherited (global-layer) channels, used to label and restore project overrides. */
  readonly baseline: AdapterMap;
  readonly scope: SettingsScope;
  readonly theme: SelectRouteOptions["theme"];
  readonly keybindings: SelectRouteOptions["keybindings"];
  readonly tui: TextInputRouteOptions["tui"];
  readonly getMaxHeight?: () => number;
  readonly requestRender: () => void;
  readonly commit: (next: AdapterMap) => void;
  readonly cancel: () => void;
}

/**
 * Nested editor pushed by `customField.openSubroute`. It owns only its working
 * map and screen stack; every route widget, the dialog frame, and persistence
 * stay with `pi-extension-settings-tui`. Changes reach the settings draft only
 * when the list screen commits, and Escape on the list discards them.
 */
class AdapterEditorRoute implements DialogRouteComponent {
  readonly title = "Adapters";
  private working: AdapterMap;
  private screen: DialogRouteComponent;
  private focusedFlag = false;

  constructor(private readonly options: AdapterEditorRouteOptions) {
    this.working = cloneAdapterMap(options.value);
    this.screen = this.listScreen();
  }

  get focused(): boolean {
    return this.focusedFlag;
  }

  set focused(value: boolean) {
    this.focusedFlag = value;
    this.screen.focused = value;
  }

  invalidate(): void {
    this.screen.invalidate();
  }

  render(width: number): readonly string[] {
    return this.screen.render(width);
  }

  handleInput(data: string): void {
    this.screen.handleInput?.(data);
  }

  private show(screen: DialogRouteComponent): void {
    this.screen = screen;
    screen.focused = this.focusedFlag;
    this.options.requestRender();
  }

  private maxHeight(): number {
    return this.options.getMaxHeight?.() ?? 18;
  }

  private listScreen(): DialogRouteComponent {
    const names = adapterNames(this.working);
    const options: SelectRouteOption[] = names.map((name) => ({
      value: `adapter:${name}`,
      label: name,
      description: this.describeAdapter(name),
    }));
    options.push({
      value: "add",
      label: "Add adapter",
      description: "Enter a new name such as dsh, claude, or team-alpha.",
    });
    options.push({
      value: "save",
      label: "Save adapters",
      description: "Apply this list to the settings draft.",
    });
    return new SelectRoute({
      title: "Adapters",
      description:
        "Declared harness adapters. No adapter is discovered until one is declared here.",
      options,
      currentValue: options[0]?.value ?? "add",
      theme: this.options.theme,
      keybindings: this.options.keybindings,
      getMaxHeight: () => this.maxHeight(),
      onSelect: (value) => this.selectListOption(value),
      onCancel: () => this.options.cancel(),
    });
  }

  private selectListOption(value: string): void {
    if (value === "add") {
      this.show(this.addScreen());
      return;
    }
    if (value === "save") {
      this.options.commit(cloneAdapterMap(this.working));
      return;
    }
    const name = value.slice("adapter:".length);
    this.show(this.adapterScreen(name));
  }

  private describeAdapter(name: string): string {
    return ADAPTER_CHANNELS.map(
      (channel) => `${channel} ${this.describeChannel(name, channel)}`,
    ).join(", ");
  }

  private describeChannel(name: string, channel: AdapterChannel): string {
    const value = this.working[name]?.[channel];
    const inherited =
      this.options.scope === "project" &&
      !isAdapterChannelOverridden(this.working, name, channel, this.options.baseline);
    if (value === null) {
      return inherited ? "disabled (inherited)" : "disabled";
    }
    if (typeof value !== "string") {
      return "not set";
    }
    return inherited ? `${value} (inherited)` : value;
  }

  private channelLabel(channel: AdapterChannel): string {
    return channel === "global" ? "global directory" : "local pattern";
  }

  private adapterScreen(name: string): DialogRouteComponent {
    const options: SelectRouteOption[] = [];
    for (const channel of ADAPTER_CHANNELS) {
      const label = this.channelLabel(channel);
      options.push({
        value: `edit:${channel}`,
        label: `Edit ${label}...`,
        description: this.describeChannel(name, channel),
      });
      options.push({
        value: `disable:${channel}`,
        label: `Disable ${label}`,
        description: "Stores an explicit null that overrides inherited channels.",
      });
      if (
        this.options.scope === "project" &&
        isAdapterChannelOverridden(this.working, name, channel, this.options.baseline)
      ) {
        options.push({
          value: `restore:${channel}`,
          label: `Restore inherited ${label}`,
          description: "Removes this project override; global values apply again.",
        });
      }
    }
    options.push({
      value: "remove",
      label: "Remove adapter",
      description:
        this.options.scope === "project"
          ? "Removes the project edits for this adapter."
          : "Removes the adapter entry.",
    });
    options.push({ value: "back", label: "Back", description: "Return to the adapter list." });
    return new SelectRoute({
      title: `Adapter ${name}`,
      description: `Adapter "${name}" global directory and local pattern.`,
      options,
      currentValue: options[0]?.value ?? "back",
      theme: this.options.theme,
      keybindings: this.options.keybindings,
      getMaxHeight: () => this.maxHeight(),
      onSelect: (value) => this.selectAdapterOption(name, value),
      onCancel: () => this.show(this.listScreen()),
    });
  }

  private selectAdapterOption(name: string, value: string): void {
    const separator = value.indexOf(":");
    const action = separator === -1 ? value : value.slice(0, separator);
    const channel = separator === -1 ? undefined : (value.slice(separator + 1) as AdapterChannel);
    switch (action) {
      case "edit":
        if (channel !== undefined) {
          this.show(this.channelScreen(name, channel));
        }
        return;
      case "disable":
        if (channel !== undefined) {
          this.working = clearAdapterChannel(this.working, name, channel);
          this.show(this.adapterScreen(name));
        }
        return;
      case "restore":
        if (channel !== undefined) {
          this.working = restoreAdapterChannel(this.working, name, channel, this.options.baseline);
          this.show(this.adapterScreen(name));
        }
        return;
      case "remove":
        this.show(this.removeScreen(name));
        return;
      default:
        this.show(this.listScreen());
    }
  }

  private channelScreen(name: string, channel: AdapterChannel): DialogRouteComponent {
    const current = this.working[name]?.[channel];
    return new TextInputRoute({
      title: `${name} ${this.channelLabel(channel)}`,
      description:
        channel === "global"
          ? "Native absolute path, ~, $NAME, or an environment variable with a fallback. Blank disables this channel."
          : "Workspace-root glob such as **/.dsh. Blank disables this channel.",
      initialValue: typeof current === "string" ? current : "",
      placeholder: "Blank disables this channel",
      tui: this.options.tui,
      theme: this.options.theme,
      keybindings: this.options.keybindings,
      getMaxHeight: () => this.maxHeight(),
      validate: (raw) => adapterChannelValueProblem(channel, raw) ?? true,
      onSubmit: (raw) => {
        this.working = setAdapterChannel(this.working, name, channel, raw);
        this.show(this.adapterScreen(name));
      },
      onCancel: () => this.show(this.adapterScreen(name)),
    });
  }

  private addScreen(): DialogRouteComponent {
    return new TextInputRoute({
      title: "Add adapter",
      description:
        "Use letters, digits, underscore, or hyphen, starting with a letter or digit. Dots, slashes, and spaces are rejected.",
      initialValue: "",
      placeholder: "dsh",
      tui: this.options.tui,
      theme: this.options.theme,
      keybindings: this.options.keybindings,
      getMaxHeight: () => this.maxHeight(),
      validate: (raw) => adapterNameProblem(raw, this.working) ?? true,
      onSubmit: (raw) => {
        const name = raw.trim();
        this.working = addAdapterEntry(this.working, name);
        this.show(this.adapterScreen(name));
      },
      onCancel: () => this.show(this.listScreen()),
    });
  }

  private removeScreen(name: string): DialogRouteComponent {
    const keepsInherited =
      this.options.scope === "project" && Object.hasOwn(this.options.baseline, name);
    return new ConfirmRoute({
      title: `Remove adapter ${name}`,
      message: keepsInherited
        ? `Remove the project edits for adapter "${name}"?`
        : `Remove adapter "${name}"?`,
      detail: keepsInherited
        ? "Inherited global channels keep applying to this adapter."
        : "The adapter entry is removed from the selected settings scope.",
      confirmLabel: "Remove",
      cancelLabel: "Cancel",
      destructive: true,
      defaultAction: "cancel",
      theme: this.options.theme,
      keybindings: this.options.keybindings,
      getMaxHeight: () => this.maxHeight(),
      onConfirm: () => {
        this.working =
          this.options.scope === "project"
            ? restoreAdapterEntry(this.working, name, this.options.baseline)
            : removeAdapterEntry(this.working, name);
        this.show(this.listScreen());
      },
      onCancel: () => this.show(this.adapterScreen(name)),
    });
  }
}

/** Builds the `Adapters` custom subroute returned by `customField.openSubroute`. */
export function createAdapterEditorRoute(options: AdapterEditorRouteOptions): DialogRouteComponent {
  return new AdapterEditorRoute(options);
}
