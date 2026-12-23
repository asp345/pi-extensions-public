import { type ExtensionUIContext, InteractiveMode } from "@earendil-works/pi-coding-agent";
import { patchOnce } from "../shared/patch.ts";

const SET_LOCAL_THEME = Symbol.for("random-theme:set-local-theme");

type ThemeResult = ReturnType<ExtensionUIContext["setTheme"]>;

interface ThemeController {
	setThemeName(name: string): ThemeResult;
}

export function installLocalTheme(): void {
	patchOnce(InteractiveMode.prototype, "random-theme:local-theme-patched", (prototype) => {
		const createUI = Reflect.get(prototype, "createExtensionUIContext") as (
			this: InteractiveMode,
		) => ExtensionUIContext;
		Reflect.set(prototype, "createExtensionUIContext", function (this: InteractiveMode) {
			const ui = createUI.call(this);
			const controller = Reflect.get(this, "themeController") as ThemeController;
			// Pi reapplies the controller's currentThemeSetting after resume, new, and reload.
			Reflect.set(ui.setTheme, SET_LOCAL_THEME, (name: string) => controller.setThemeName(name));
			return ui;
		});
		return () => Reflect.set(prototype, "createExtensionUIContext", createUI);
	});
}

export function setLocalTheme(ui: ExtensionUIContext, name: string): ThemeResult {
	const apply = Reflect.get(ui.setTheme, SET_LOCAL_THEME) as (name: string) => ThemeResult;
	return apply(name);
}
