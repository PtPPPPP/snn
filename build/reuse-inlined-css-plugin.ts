import type { Plugin } from "vite";

const PRELOAD_HELPER_ID = "\0vite/preload-helper.js";
const CSS_SELECTOR_LINE = /const\s+cssSelector\s*=\s*isCss\s*\?\s*['"]\[rel=\\?"stylesheet\\?"\]['"]\s*:\s*['"]['"];?/;

/**
 * Lets Vite's dynamic-import CSS preloader treat <style data-snn-inline-css="...">
 * tags injected by build-public-documents.mjs as already loaded stylesheets.
 */
export function reuseInlinedStylesheets(): Plugin {
  return {
    name: "snn:reuse-inlined-stylesheets",
    apply: "build",
    enforce: "post",
    transform(code, id) {
      if (id !== PRELOAD_HELPER_ID) return null;
      const match = CSS_SELECTOR_LINE.exec(code);
      if (!match) {
        throw new Error(
          "snn:reuse-inlined-stylesheets could not locate cssSelector in Vite preload-helper.js",
        );
      }
      const injection = `
      if (isCss && typeof document !== "undefined") {
        const inlinePath = dep.startsWith("/") ? dep : new URL(dep, location.href).pathname;
        const inlinedStyles = document.querySelectorAll("style[data-snn-inline-css]");
        for (let i = inlinedStyles.length - 1; i >= 0; i--) {
          if (inlinedStyles[i].getAttribute("data-snn-inline-css") === inlinePath) return;
        }
      }`;
      const insertAt = match.index + match[0].length;
      return {
        code: code.slice(0, insertAt) + injection + code.slice(insertAt),
        map: null,
      };
    },
  };
}
