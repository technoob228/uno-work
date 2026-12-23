/** The Drafts list: every unsent message can be found from it. */
import "../../index.css";

import { page, userEvent } from "vitest/browser";
import { beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  useNavigate: () => navigate,
  useParams: () => null,
}));

const { useComposerDraftStore } = await import("../../composerDraftStore");
const { useChatBoxFiles } = await import("../chat/chatBoxFiles");
const { SidebarDraftsBlock } = await import("./SidebarDraftsBlock");

const leave = (count: number) => {
  const { setPrompt } = useComposerDraftStore.getState();
  for (let n = 1; n <= count; n += 1) {
    setPrompt({ environmentId: "env", threadId: `chat-${n}` } as never, `words ${n}`);
  }
};
const rows = () =>
  [...document.querySelectorAll('[title="Not sent yet. Click to open"]')].map(
    (row) => row.textContent,
  );

beforeEach(() => {
  navigate.mockReset();
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  useChatBoxFiles.setState({ boxes: {}, gone: {} });
});

it("the message left last is on top, and the ones past the fifth are a click away", async () => {
  leave(7);
  await render(<SidebarDraftsBlock />);
  expect(rows()).toEqual(["words 7", "words 6", "words 5", "words 4", "words 3"]);

  await userEvent.click(page.getByText("Show 2 more"));
  expect(rows()).toHaveLength(7);
  await userEvent.click(page.getByText("words 1"));
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { environmentId: "env", threadId: "chat-1" } }),
  );
  await userEvent.click(page.getByText("Show less"));
  expect(rows()).toHaveLength(5);
});

it("a short list has nothing to unfold", async () => {
  leave(5);
  await render(<SidebarDraftsBlock />);
  expect(rows()).toHaveLength(5);
  await expect.element(page.getByTestId("sidebar-drafts-more")).not.toBeInTheDocument();
});

it("a draft whose only file didn't survive a reload stays, says so, and goes with its cross", async () => {
  useComposerDraftStore.setState({
    draftThreadsByThreadKey: { d1: { environmentId: "env", threadId: "t1" } as never },
  });
  useChatBoxFiles.setState({ gone: { "env:t1": ["passport.pdf"], "env:t2": ["a.pdf", "b.pdf"] } });
  await render(<SidebarDraftsBlock />);
  const items = () => [...document.querySelectorAll("li")].map((row) => row.textContent);
  expect(items()).toEqual(["passport.pdfAttach again", "a.pdf and 1 moreAttach again"]);

  await userEvent.click(
    page.getByTitle("passport.pdf is no longer attached. Attach it again to send it."),
  );
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ params: { draftId: "d1" } }));

  await userEvent.click(page.getByRole("button", { name: "Discard passport.pdf" }));
  expect(items()).toEqual(["a.pdf and 1 moreAttach again"]);
  await userEvent.click(page.getByRole("button", { name: "Discard a.pdf and 1 more" }));
  await expect.element(page.getByTestId("sidebar-drafts")).not.toBeInTheDocument();
  expect(useChatBoxFiles.getState().gone).toEqual({});
});
