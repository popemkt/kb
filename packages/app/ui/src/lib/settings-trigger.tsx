// oxlint-disable-next-line no-restricted-imports -- the gear is Settings' own, and this is its one way in
import { GearSixIcon } from "@phosphor-icons/react";
import { navigate } from "@kb/ui-sdk";
import { HeaderButton } from "@/lib/header-button";

/** Where the Settings page is drawn (`SettingsView`, DESIGN-UI.md → Settings). */
export const SETTINGS_PATH = "/settings";

/**
 * The one way to Settings on screen: the corner of the shell's header,
 * which every page is drawn under, so every page shows exactly one. It wears the gear, which nothing else wears (a view's own options
 * wear `ViewOptionsGlyph`), and opens the page in the focused pane.
 * `waiting` is what waits for the person there, in words: its name says it,
 * and a dot marks it where the header is too narrow for a line of its own.
 */
export function SettingsTrigger({ waiting = null }: { readonly waiting?: string | null }) {
  const label = waiting === null ? "Settings" : `Settings, ${waiting}`;
  return (
    <HeaderButton
      label={label}
      className="relative"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => navigate(SETTINGS_PATH)}
    >
      <GearSixIcon size={15} />
      {waiting === null ? null : (
        <span
          data-settings-dot="true"
          className="absolute top-0.5 right-0.5 hidden size-1.5 rounded-full bg-primary narrow-header:block pointer-coarse:top-2.5 pointer-coarse:right-2.5"
        />
      )}
    </HeaderButton>
  );
}
