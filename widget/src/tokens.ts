// Widget-side mirror of the @greenwichsteps/design-system tokens. Values are
// guarded equal to the dependency (dist/tokens.css + themes/burnside.css) by
// test/tokens.spec.ts (single source of truth). Only the tokens styles.ts
// reads are included, since every one is written into the widget's :host rule
// on the customer's page. The widget never loads webfonts — font stacks fall
// back to system fonts on client sites.
const T = {
  "--bs-ink": "#121317",
  "--bs-surface": "#FFFFFF",
  "--bs-magenta": "#FF4D9D",
  "--bs-magenta-press": "#E23B86",
  "--bs-magenta-tint": "rgba(255,77,157,0.14)",
  "--bs-on-magenta": "#121317",
  "--bs-hairline": "#DCD9CF",
  "--bs-muted": "#6E6C66",
  "--bs-hover": "rgba(18,19,23,0.05)",
  "--bs-error": "#C8462F",
  "--bs-radius-sm": "8px",
  "--bs-radius-md": "10px",
  "--bs-radius-lg": "16px",
  "--bs-radius-pill": "999px",
  "--bs-font-sans": "'GT America', system-ui, sans-serif",
  "--bs-font-display": "'Canela', Georgia, serif",
  "--bs-shadow-pop": "0 12px 40px rgba(18,19,23,0.16)",
  "--bs-shadow-sm": "0 2px 8px rgba(0,0,0,0.3)",
  "--bs-on-ink": "#F4F2EC",
  "--bs-dur": "140ms",
  "--bs-ease": "cubic-bezier(.2,.6,.2,1)",
} as const;

export const TOKENS: string = Object.entries(T)
  .map(([k, v]) => `${k}: ${v};`)
  .join("\n  ");

export const BRAND = {
  magenta: T["--bs-magenta"],
  paper: "#F4F2EC",
  ink: T["--bs-ink"],
} as const;

export const WIDGET_TOKEN_KEYS = Object.keys(T);

export function parseTokens(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  const rootMatch = css.match(/:root\s*\{([\s\S]*)\}/);
  const body = rootMatch?.[1] ?? css;
  const re = /(--[\w-]+)\s*:\s*([^;]+);/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const name = m[1];
    const value = m[2];
    if (name && value) out[name.trim()] = value.trim();
  }
  return out;
}
