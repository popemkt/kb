/**
 * The page's own modules, which an extension's page half reads rather than
 * carries (`HOST_MODULES`): kb's SDK and the page's host API as the page's
 * own objects, its one React, and the one zod.
 *
 * Each is held whole, since a half may read any name of it, so nothing a
 * page draws with imports this module: what only a half could name (every
 * language zod speaks, say) would load with every page. `served-modules.ts`
 * asks for it when a half, or a reader of what halves are served, does.
 */
import { EXTENSION_SDK, installHostModules } from "@kb/contracts";
// oxlint-disable-next-line no-restricted-imports -- the page's one React, handed whole to a page half
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as zod from "zod";
import { PAGE_EXTENSION_SDK } from "./page-extension-sdk";

export const PAGE_MODULES = {
  "kb-ext-sdk": EXTENSION_SDK,
  "kb-ext-sdk/page": PAGE_EXTENSION_SDK,
  zod,
  "zod/v4": zod,
  react: React,
  "react/jsx-runtime": jsxRuntime,
};

installHostModules("page", PAGE_MODULES);
