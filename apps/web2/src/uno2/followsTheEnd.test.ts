import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../components/sidebar/SidebarShowButton", () => ({ SidebarShowButton: () => null }));

const { endMovedAway } = await import("../components/uno2/FluidBotView");

describe("the talk stays at its end", () => {
  const at = { distance: 260, contentChanged: true, mode: "following" };
  it("when several answers land one after another", () => {
    expect(endMovedAway(at)).toBe(true);
  });
  it("but lets the person go who scrolls up themselves or has already left", () => {
    expect(endMovedAway({ ...at, contentChanged: false })).toBe(false);
    expect(endMovedAway({ ...at, mode: "free" })).toBe(false);
    expect(endMovedAway({ ...at, distance: 20 })).toBe(false);
  });
});
