import { describe, it, expect, vi } from "vitest";
import { Popover } from "../src/popover";

describe("Popover branding credit", () => {
  it("renders the credit when showBranding is true", () => {
    const p = new Popover({ onSubmit: vi.fn(), onCancel: vi.fn(), showBranding: true, tags: [] });
    const credit = p.el.querySelector(".bs-pop-credit");
    expect(credit).not.toBeNull();
    expect(credit!.textContent).toBe("Powered by Burnside Steps");
  });
  it("omits the credit when showBranding is false", () => {
    const p = new Popover({ onSubmit: vi.fn(), onCancel: vi.fn(), showBranding: false, tags: [] });
    expect(p.el.querySelector(".bs-pop-credit")).toBeNull();
  });
});
