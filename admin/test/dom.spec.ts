import { describe, it, expect } from "vitest";
import { esc } from "../dom";

describe("esc", () => {
  it("escapes single quotes", () => {
    expect(esc("a' onmouseover='x")).toBe("a&#39; onmouseover=&#39;x");
  });
  it("escapes the other four", () => {
    expect(esc(`&<>"`)).toBe("&amp;&lt;&gt;&quot;");
  });
});
