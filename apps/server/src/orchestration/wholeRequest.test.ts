import { describe, expect, it } from "vitest";

import { extractPendingApprovalRequest } from "../remoteComputers/botHandedHttp.ts";
import { wholeDetailBeside, wholeRequestDetail } from "./wholeRequest.ts";

const long = `echo ${"a".repeat(600)} && rm -rf build`;
const bash = (command: string, detail: string) => ({
  requestKind: "command",
  detail,
  args: { toolName: "Bash", input: { command } },
});

describe("wholeRequestDetail", () => {
  it("has the end of a command whose summary was cut without a mark", () => {
    const cut = `Bash: ${long.slice(0, 400)}`;
    expect(wholeRequestDetail(bash(long, cut))).toBe(long);
    expect(wholeRequestDetail(bash("npm test", "Bash: npm test"))).toBe("npm test");
  });

  it("keeps the words that say why it is asked", () => {
    expect(wholeRequestDetail(bash("git push", "Sends your work to GitHub"))).toBe(
      "Sends your work to GitHub\ngit push",
    );
  });

  it("takes the summary of an agent that sends nothing else, and marks its own cut", () => {
    expect(wholeRequestDetail({ requestKind: "command", detail: long })).toBe(long);
    expect(wholeRequestDetail({ requestKind: "command", detail: "a".repeat(5_000) })).toMatch(
      /^a{3997}\.\.\.$/,
    );
    expect(wholeRequestDetail({ requestKind: "command" })).toBeUndefined();
  });

  it("stands beside a line only when it says more", () => {
    expect(wholeDetailBeside({ requestKind: "command", detail: "pwd" })).toEqual({});
    expect(wholeDetailBeside({ requestKind: "command" })).toEqual({});
    expect(wholeDetailBeside(bash("pwd", "Bash: pwd"))).toEqual({ wholeDetail: "pwd" });
    expect(wholeDetailBeside({ requestKind: "command", detail: long })).toEqual({
      wholeDetail: long,
    });
  });

  it("names the file, not the text that goes into it", () => {
    const input = { file_path: "/work/shop/cart.ts", old_string: "a", new_string: "b" };
    const detail = `Edit: ${JSON.stringify(input)}`;
    const args = { toolName: "Edit", input };
    expect(wholeRequestDetail({ requestKind: "file-change", detail, args })).toBe(
      "/work/shop/cart.ts",
    );
  });

  it("goes to the bot that leads the chat", () => {
    const activity = (payload: object) => ({
      kind: "approval.requested",
      summary: "Command approval requested",
      payload: { requestId: "apr-1", requestKind: "command", ...payload },
    });
    const detail = `${long.slice(0, 177)}...`;
    const whole = extractPendingApprovalRequest([activity({ detail, wholeDetail: long })], []);
    expect(whole?.detail).toBe(long);
    // From before this field: the cut stays visible.
    expect(extractPendingApprovalRequest([activity({ detail })], [])?.detail).toBe(detail);
  });
});
