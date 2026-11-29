// Mantine normally injects theme variables and breakpoint classes as runtime <style> tags,
// which the page CSP (style-src 'self') blocks. This plugin renders the same CSS at build time
// into a static stylesheet, and the provider runs with withCssVariables/withGlobalClasses off.
import { convertCssVariables, defaultCssVariablesResolver, mergeMantineTheme, DEFAULT_THEME, keys, px, em } from '@mantine/core';

const id = 'virtual:mantine-static.css';

export function renderMantineCss(override) {
  const theme = mergeMantineTheme(DEFAULT_THEME, override);
  const vars = defaultCssVariablesResolver(theme);
  const scheme = convertCssVariables({ variables: {}, dark: { '--mantine-color-scheme': 'dark' }, light: { '--mantine-color-scheme': 'light' } }, ':root');
  const classes = keys(theme.breakpoints).map(breakpoint => {
    const value = px(theme.breakpoints[breakpoint]);
    return `@media (max-width: ${em(value - 0.1)}) {.mantine-visible-from-${breakpoint} {display: none !important;}}`
      + `@media (min-width: ${em(value)}) {.mantine-hidden-from-${breakpoint} {display: none !important;}}`;
  }).join('\n');
  return `${convertCssVariables(vars, ':root')}\n${scheme}\n${classes}\n`;
}

export function mantineStaticCss() {
  return {
    name: 'mantine-static-css',
    resolveId(source) { return source === id ? '\0' + id : undefined; },
    async load(source) {
      if (source !== '\0' + id) return undefined;
      const { theme } = await import('../src/theme.js');
      return renderMantineCss(theme);
    },
  };
}
