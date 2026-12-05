import assert from "node:assert/strict";
import type {
  DialogRouteComponent,
  SelectRouteOptions,
  TextInputRouteOptions,
} from "pi-extension-settings-tui";
import { describe, it } from "vitest";
import {
  type AdapterMap,
  cloneAdapterMap,
  createAdapterEditorRoute,
} from "../../src/config/adapters-editor.js";

const DOWN = "\x1b[B";
const ENTER = "\r";
const BACKSPACE = String.fromCharCode(127);
const ESCAPE = "\x1b";

const testTheme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  italic: (text: string) => text,
  underline: (text: string) => text,
  inverse: (text: string) => text,
} as unknown as SelectRouteOptions["theme"];

const testKeybindings = {
  matches: () => false,
} as unknown as SelectRouteOptions["keybindings"];

const testTui = { requestRender: () => undefined } as unknown as TextInputRouteOptions["tui"];

interface Harness {
  readonly route: DialogRouteComponent;
  readonly committed: AdapterMap[];
  readonly cancelled: () => number;
  paint(): string;
  press(...keys: string[]): void;
  type(text: string): void;
}

function openEditor(options: {
  readonly value: AdapterMap;
  readonly baseline?: AdapterMap;
  readonly scope?: "global" | "project";
}): Harness {
  const committed: AdapterMap[] = [];
  let cancellations = 0;
  const route = createAdapterEditorRoute({
    value: options.value,
    baseline: options.baseline ?? {},
    scope: options.scope ?? "global",
    theme: testTheme,
    keybindings: testKeybindings,
    tui: testTui,
    getMaxHeight: () => 24,
    requestRender: () => undefined,
    commit: (next) => committed.push(cloneAdapterMap(next)),
    cancel: () => {
      cancellations += 1;
    },
  });
  route.focused = true;
  return {
    route,
    committed,
    cancelled: () => cancellations,
    paint: () => route.render(80).join("\n"),
    press: (...keys) => {
      for (const key of keys) {
        route.handleInput?.(key);
      }
    },
    type: (text) => {
      for (const character of text) {
        route.handleInput?.(character);
      }
    },
  };
}

describe("nested adapter route", () => {
  it("lists adapters, adds the first one, and commits the edited map", () => {
    const editor = openEditor({ value: {} });
    assert.match(editor.paint(), /Add adapter/);
    assert.match(editor.paint(), /Save adapters/);

    editor.press(ENTER);
    editor.type("dsh");
    assert.match(editor.paint(), /Enter apply/);
    editor.press(ENTER);
    assert.match(editor.paint(), /Edit global directory/);
    editor.press(ESCAPE);
    assert.match(editor.paint(), /dsh/);

    editor.press(DOWN, DOWN, ENTER);
    assert.deepEqual(editor.committed, [{ dsh: {} }]);
  });

  it("edits a channel and disables it with an empty value", () => {
    const editor = openEditor({ value: { dsh: { global: "~/.dsh", local: "**/.dsh" } } });
    editor.press(ENTER);
    assert.match(editor.paint(), /Edit global directory/);
    editor.press(ENTER);
    assert.match(editor.paint(), /~\/\.dsh/);
    editor.press(BACKSPACE, BACKSPACE, BACKSPACE, BACKSPACE, BACKSPACE, BACKSPACE, ENTER);
    assert.match(editor.paint(), /Disable global directory/);
    editor.press(ESCAPE);
    editor.press(DOWN, DOWN, ENTER);
    assert.deepEqual(editor.committed, [{ dsh: { global: null, local: "**/.dsh" } }]);
  });

  it("rejects invalid and duplicate adapter names without leaving the add screen", () => {
    const editor = openEditor({ value: { dsh: {} } });
    editor.press(DOWN, ENTER);
    editor.type("team.alpha");
    editor.press(ENTER);
    assert.match(editor.paint(), /literal settings key/);
    editor.press(ESCAPE);
    editor.press(DOWN, ENTER);
    editor.type("dsh");
    editor.press(ENTER);
    assert.match(editor.paint(), /already exists/);
    assert.deepEqual(editor.committed, []);
  });

  it("removes a declared adapter after confirmation", () => {
    const editor = openEditor({ value: { dsh: { global: "~/.dsh" }, claude: {} } });
    editor.press(DOWN, ENTER);
    editor.press(DOWN, DOWN, DOWN, DOWN, ENTER);
    assert.match(editor.paint(), /Remove adapter/);
    editor.press("y");
    assert.match(editor.paint(), /claude/);
    editor.press(DOWN, DOWN, ENTER);
    assert.deepEqual(editor.committed, [{ claude: {} }]);
  });

  it("restores inherited values instead of deleting global configuration", () => {
    const baseline: AdapterMap = { dsh: { global: "~/.dsh", local: "**/.dsh" } };
    const editor = openEditor({
      value: { dsh: { global: null, local: "**/.project" } },
      baseline,
      scope: "project",
    });
    editor.press(ENTER);
    assert.match(editor.paint(), /Restore inherited global directory/);
    editor.press(DOWN, DOWN, ENTER);
    assert.match(editor.paint(), /~\/\.dsh/);
    editor.press(ESCAPE);
    editor.press(DOWN, DOWN, ENTER);
    assert.deepEqual(editor.committed, [{ dsh: { global: "~/.dsh", local: "**/.project" } }]);
  });

  it("cancels without committing when the list is dismissed", () => {
    const editor = openEditor({ value: { dsh: {} } });
    editor.press(ESCAPE);
    assert.deepEqual(editor.committed, []);
    assert.equal(editor.cancelled(), 1);
  });
});
