/**
 * Disable `@openuidev/react-lang`'s automatic `@openuidev/devtools` mount by
 * default.
 *
 * `@openuidev/react-lang` 1.4.3 unconditionally executes `devtoolsBootstrap.ts`
 * when `process.env.NODE_ENV === "development"` and exposes no public prop or
 * `Renderer` option to turn it off. Mounting `<OpenUIDevtools enabled={false} />`
 * also fails to suppress it because `@openuidev/devtools` returns early before
 * registering with the singleton guard.
 *
 * Pre-setting the `openui.devtools.autoMount` guard symbol before
 * `@openuidev/react-lang` evaluates skips the floating launcher and CDN load
 * without altering `NODE_ENV` or using brittle CSS selectors.
 *
 * Set `VITE_OPENUI_DEVTOOLS=true` to re-enable auto-mounting during dev.
 */
if (import.meta.env?.VITE_OPENUI_DEVTOOLS !== "true") {
  (globalThis as Record<PropertyKey, unknown>)[
    Symbol.for("openui.devtools.autoMount")
  ] = true;
}
