import { describe, expect, it } from "vitest";

import { decodeExcerptEntities } from "./docExcerpt";

describe("decodeExcerptEntities", () => {
  it("decodes what the bot service leaves in an excerpt", () => {
    expect(decodeExcerptEntities("Git &amp; agent activity &#183; 7d")).toBe("Git & agent activity · 7d");
    expect(decodeExcerptEntities("a &lt;b&gt; &quot;c&quot; &#x2014; d")).toBe('a <b> "c" — d');
  });

  it("leaves plain text and unknown entities alone", () => {
    expect(decodeExcerptEntities("R&D, 5 & 6")).toBe("R&D, 5 & 6");
    expect(decodeExcerptEntities("&bogus; &#0;")).toBe("&bogus; &#0;");
  });
});
