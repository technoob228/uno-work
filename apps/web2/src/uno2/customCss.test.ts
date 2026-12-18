import { describe, expect, it } from "vitest";

import { isSafeCssUrl, MAX_CUSTOM_CSS_BYTES, sanitizeCustomCss } from "./customCss";
import { normalizeCustomCss } from "./workspaceUiModel";

const clean = (css: string) => sanitizeCustomCss(css) ?? "";

/** Nothing that loads from outside or runs script survives, whatever the spelling. */
const expectInert = (css: string) => {
  const out = clean(css).toLowerCase();
  expect(out).not.toMatch(/@import|expression|behavior|binding|javascript|https?:|\/\/evil|data:/);
  expect(out).not.toContain("<");
};

describe("custom CSS: what stays", () => {
  it("keeps ordinary rules, variables, media queries and nesting", () => {
    const css = `
      :root { --primary: oklch(0.6 0.2 250); }
      .sidebar a:hover, .card > .title { color: var(--primary) !important; padding: 4px 8px; }
      @media (min-width: 600px) { .card { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      .row { &:hover { background: color-mix(in oklab, red 10%, transparent); } }
      @keyframes spin { from { transform: rotate(0deg); } 50% { opacity: .5; } }
    `;
    const out = clean(css);
    expect(out).toContain(":root{--primary:oklch(0.6 0.2 250);}");
    expect(out).toContain("color:var(--primary) !important;");
    expect(out).toContain("@media (min-width: 600px){");
    expect(out).toContain("repeat(2, minmax(0, 1fr))");
    expect(out).toContain("&:hover{background:color-mix(in oklab, red 10%, transparent);}");
    expect(out).toContain("@keyframes spin{from{transform:rotate(0deg);}50%{opacity:.5;}}");
  });

  it("keeps Tailwind-style escaped class names working", () => {
    expect(clean(".md\\:flex { display: flex; }")).toBe(".md\\:flex{display:flex;}");
  });

  it("keeps url() to this page only", () => {
    expect(clean(".a { background: url(/icons/a.svg); }")).toBe(
      '.a{background:url("/icons/a.svg");}',
    );
    expect(clean('.a { mask: url("#m"); }')).toBe('.a{mask:url("#m");}');
  });
});

describe("custom CSS: what goes", () => {
  it("drops @import however it is spelled", () => {
    for (const css of [
      '@import url("https://evil.example/x.css"); .a{color:red}',
      "@IMPORT 'https://evil.example/x.css'; .a{color:red}",
      "@\\69mport 'https://evil.example/x.css'; .a{color:red}",
      "@im\\port 'x.css'; .a{color:red}",
      "/* hi */@import/**/'x.css'; .a{color:red}",
    ]) {
      expectInert(css);
      expect(clean(css)).toBe(".a{color:red;}");
    }
  });

  it("drops url() to the outside, escaped, commented or in any case", () => {
    for (const css of [
      ".a{background:url(https://evil.example/p.png)}",
      ".a{background:URL( 'https://evil.example/p.png' )}",
      ".a{background:\\75 rl(https://evil.example/p.png)}",
      ".a{background:\\75rl(//evil.example/p.png)}",
      ".a{background:u\\rl(data:image/png;base64,AAA)}",
      ".a{background:url(/\\/evil.example/p.png)}",
      ".a{background:url('/\t/evil.example')}",
      ".a{background:url(java\\73 cript:alert(1))}",
      ".a{background:image-set('https://evil.example/p.png' 1x)}",
      ".a{background:-webkit-image-set(url(/ok.png) 1x)}",
      ".a{src:src('https://evil.example')}",
      ".a{background:url(https://evil.example/p.png) /* ) */}",
    ]) {
      expectInert(css);
      expect(clean(css)).toBe(".a{}");
    }
  });

  it("drops expression(), behavior and -moz-binding, escaped or split by comments", () => {
    for (const css of [
      ".a{width:expression(alert(1))}",
      ".a{width:EXPRESSION(alert(1))}",
      ".a{width:ex/**/pression(alert(1))}",
      ".a{width:\\65 xpression(alert(1))}",
      ".a{behavior:url(#x.htc)}",
      ".a{BEHAVIOR:url(#x.htc)}",
      ".a{beh\\61vior:url(#x.htc)}",
      ".a{-moz-binding:url(#xbl)}",
      ".a{-MOZ-BINDING:url(#xbl)}",
      ".a{-moz-\\62inding:url(#xbl)}",
    ]) {
      expectInert(css);
      expect(clean(css)).toBe(".a{}");
    }
  });

  it("drops javascript: in strings and attribute selectors", () => {
    expectInert(".a{content:'javascript:alert(1)'}");
    expectInert('a[href^="java\\73 cript:"]{color:red}');
    expect(clean('a[href^="java\\73 cript:"]{color:red}')).toBe("");
  });

  it("never lets </style> or HTML comments out", () => {
    const css = ".a{color:red}</style><script>alert(1)</script><!-- --> .b{color:blue}";
    expectInert(css);
    expect(clean(".a{content:'</style>'}")).toBe('.a{content:"\\3c /style\\3e ";}');
  });

  it("drops at-rules outside the whitelist and keeps what follows", () => {
    expect(clean("@font-face{font-family:x;src:url(/f.woff)} .a{color:red}")).toBe(
      ".a{color:red;}",
    );
    expect(clean("@namespace svg url(http://www.w3.org/2000/svg); .a{color:red}")).toBe(
      ".a{color:red;}",
    );
  });

  it("keeps two words apart that a dropped comment separated", () => {
    // Without a separator "a/**/b" would be written back as one word "ab".
    expect(clean(".x{font-family:a/**/b}")).toBe(".x{font-family:a/**/b;}");
  });

  it("caps the size and ignores what isn't text", () => {
    const big = Array.from({ length: 2000 }, (_, i) => `.c${i}{color:red}`).join("");
    expect(clean(big).length).toBeLessThanOrEqual(MAX_CUSTOM_CSS_BYTES);
    expect(sanitizeCustomCss(42)).toBeUndefined();
    expect(sanitizeCustomCss("   ")).toBeUndefined();
    expect(normalizeCustomCss(".a{color:red}")).toBe(".a{color:red;}");
  });
});

describe("isSafeCssUrl", () => {
  it("allows only this page", () => {
    expect(isSafeCssUrl("#frag")).toBe(true);
    expect(isSafeCssUrl("/icons/a.svg")).toBe(true);
    expect(isSafeCssUrl("./a.png")).toBe(true);
    for (const bad of [
      "https://x",
      "//x",
      "/\\x",
      "data:x",
      "javascript:x",
      "a.png",
      "/a b",
      "/\t/x",
    ]) {
      expect(isSafeCssUrl(bad)).toBe(false);
    }
  });
});
