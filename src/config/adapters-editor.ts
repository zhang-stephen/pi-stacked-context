import { isDeepStrictEqual } from "node:util";
import { isPlainRecord } from "pi-extension-settings-tui";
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
