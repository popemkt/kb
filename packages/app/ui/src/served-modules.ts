/**
 * What this page serves extensions, by the specifier a page half imports it
 * with: the page's own modules (`page-modules.ts`), loaded and installed the
 * first time they are asked for, and the same objects from then on.
 */
export async function servedModules(): Promise<Readonly<Record<string, unknown>>> {
  const { PAGE_MODULES } = await import("@/page-modules");
  return PAGE_MODULES;
}
