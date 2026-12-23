import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("./ui/sidebar", () => ({
  SidebarInset: (props: { children: React.ReactNode }) => <main>{props.children}</main>,
}));

import { ChatDidNotOpen, ChatRouteWaiting, PageNotFound } from "./RouteDeadEnd";

describe("addresses that lead nowhere", () => {
  it("say what happened and lead Home", () => {
    for (const page of [<PageNotFound key="p" />, <ChatDidNotOpen key="c" />]) {
      expect(renderToStaticMarkup(page)).toContain("Go to Home");
    }
  });

  it("a chat gets time to load first", () => {
    expect(renderToStaticMarkup(<ChatRouteWaiting loading />)).toContain("Loading chat…");
    expect(renderToStaticMarkup(<ChatRouteWaiting loading={false} />)).toBe("");
  });
});
