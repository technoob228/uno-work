import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAccountRequest, mockAccountTransport, mockEnvironmentFetchJson } = vi.hoisted(() => ({
  mockAccountRequest: vi.fn(),
  mockAccountTransport: vi.fn(() => "direct" as "direct" | "proxy" | "none"),
  mockEnvironmentFetchJson: vi.fn(),
}));

vi.mock("../account/unoAccount", () => {
  class MockAccountHttpError extends Error {
    readonly status: number;
    readonly body: unknown;
    constructor(status: number, message: string, body: unknown = null) {
      super(message);
      this.name = "AccountHttpError";
      this.status = status;
      this.body = body;
    }
  }
  return {
    AccountHttpError: MockAccountHttpError,
    accountRequest: mockAccountRequest,
    accountTransport: mockAccountTransport,
  };
});

vi.mock("../environments/http/target", () => ({
  environmentFetchJson: mockEnvironmentFetchJson,
}));

const { AccountHttpError } = await import("../account/unoAccount");
const {
  listWorkComputersPolicy,
  matchWorkComputerPolicy,
  parseWorkComputersPolicy,
  updateWorkComputerPolicy,
} = await import("./workComputersPolicy");
const { disconnectConnector, updateConnectorById } = await import("../lib/setupApi");

describe("Wave 2B alignment: Work Computers policy API", () => {
  beforeEach(() => {
    mockAccountRequest.mockReset();
    mockAccountTransport.mockReset();
    mockAccountTransport.mockReturnValue("direct");
    mockEnvironmentFetchJson.mockReset();
  });

  it("parses botExecEnabled, botAllowedFolders, and localPolicy in camelCase and snake_case", () => {
    const parsed = parseWorkComputersPolicy({
      computers: [
        {
          id: "10",
          name: "Mikhail’s MacBook Air",
          online: true,
          botExecEnabled: true,
          botAllowedFolders: ["~/uno-project", "~/docs"],
          localPolicy: {
            alwaysBlocked: ["keychain", "ssh", "~/.aws"],
          },
        },
        {
          computer_id: 22,
          hostname: "studio-mac.local",
          bot_exec_enabled: false,
          bot_allowed_folders: ["~/work"],
          local_policy: {
            always_blocked: ["docker"],
          },
        },
      ],
    });

    expect(parsed).toEqual([
      {
        id: "10",
        name: "Mikhail’s MacBook Air",
        online: true,
        botExecEnabled: true,
        botAllowedFolders: ["~/uno-project", "~/docs"],
        localPolicy: {
          alwaysBlocked: ["keychain", "ssh", "~/.aws"],
        },
      },
      {
        id: "22",
        name: "studio-mac.local",
        botExecEnabled: false,
        botAllowedFolders: ["~/work"],
        localPolicy: {
          always_blocked: ["docker"],
          alwaysBlocked: ["docker"],
        },
      },
    ]);
  });

  it("matches policy records by helperComputerId, computer:<id>, aliasIds, or hostname", () => {
    const records = parseWorkComputersPolicy([
      { id: "10", name: "MacBook-Air.local", botExecEnabled: false, botAllowedFolders: [] },
    ]);

    expect(matchWorkComputerPolicy(records, { helperComputerId: "10" })?.id).toBe("10");
    expect(matchWorkComputerPolicy(records, { id: "computer:10" })?.id).toBe("10");
    expect(matchWorkComputerPolicy(records, { aliasIds: ["10"] })?.id).toBe("10");
    expect(matchWorkComputerPolicy(records, { name: "macbook-air" })?.id).toBe("10");
    expect(matchWorkComputerPolicy(records, { id: "99", name: "other-mac" })).toBeNull();
  });

  it("reads GET /api/v1/work/computers and patches PATCH /api/v1/work/computers/{id}", async () => {
    mockAccountRequest.mockResolvedValueOnce({
      computers: [
        {
          id: "10",
          name: "Mikhail’s MacBook Air",
          botExecEnabled: false,
          botAllowedFolders: [],
        },
      ],
    });
    const list = await listWorkComputersPolicy();
    expect(mockAccountRequest).toHaveBeenCalledWith("GET", "/api/v1/work/computers");
    expect(list).toHaveLength(1);

    mockAccountRequest.mockResolvedValueOnce({
      computer: {
        id: "10",
        name: "Mikhail’s MacBook Air",
        botExecEnabled: true,
        botAllowedFolders: ["~/uno-project"],
      },
    });
    const updated = await updateWorkComputerPolicy({
      computerId: "10",
      botExecEnabled: true,
      botAllowedFolders: ["~/uno-project"],
    });
    expect(mockAccountRequest).toHaveBeenCalledWith("PATCH", "/api/v1/work/computers/10", {
      botExecEnabled: true,
      botAllowedFolders: ["~/uno-project"],
    });
    expect(updated?.botExecEnabled).toBe(true);
    expect(updated?.botAllowedFolders).toEqual(["~/uno-project"]);
  });
});

describe("Wave 2B alignment: Multi-account connector by-id PATCH & DELETE", () => {
  beforeEach(() => {
    mockAccountRequest.mockReset();
    mockAccountTransport.mockReset();
    mockAccountTransport.mockReturnValue("direct");
    mockEnvironmentFetchJson.mockReset();
  });

  it("updates label and default flag via PATCH /api/v1/work/connectors/by-id/{id}", async () => {
    mockAccountRequest.mockResolvedValueOnce({ ok: true });
    await updateConnectorById({ connectorId: 42, label: "Work", isDefault: true });
    expect(mockAccountRequest).toHaveBeenCalledWith("PATCH", "/api/v1/work/connectors/by-id/42", {
      label: "Work",
      display_label: "Work",
      is_default: true,
    });
  });

  it("deletes via DELETE /api/v1/work/connectors/by-id/{id} when signed in & id present", async () => {
    mockAccountRequest.mockResolvedValueOnce({ ok: true });
    const res = await disconnectConnector({
      environmentId: "env-1" as never,
      provider: "gmail",
      account: "personal@gmail.com",
      connectorId: 42,
    });
    expect(res).toEqual({ ok: true });
    expect(mockAccountRequest).toHaveBeenCalledWith("DELETE", "/api/v1/work/connectors/by-id/42");
    expect(mockEnvironmentFetchJson).not.toHaveBeenCalled();
  });

  it("falls back to legacy daemon DELETE with query params on 404 or signed-out transport", async () => {
    mockAccountRequest.mockRejectedValueOnce(new AccountHttpError(404, "Not Found", null));
    mockEnvironmentFetchJson.mockResolvedValueOnce({ ok: true });
    const res404 = await disconnectConnector({
      environmentId: "env-1" as never,
      provider: "gmail",
      account: "personal@gmail.com",
      connectorId: 42,
    });
    expect(res404).toEqual({ ok: true });
    expect(mockEnvironmentFetchJson).toHaveBeenCalledWith({
      environmentId: "env-1",
      pathname: "/api/manager/connectors/gmail?connector_id=42&account=personal%40gmail.com",
      method: "DELETE",
    });

    mockAccountRequest.mockReset();
    mockEnvironmentFetchJson.mockReset();
    mockAccountTransport.mockReturnValue("none");
    mockEnvironmentFetchJson.mockResolvedValueOnce({ ok: true });
    await disconnectConnector({
      environmentId: "env-1" as never,
      provider: "notion",
      account: "UNO",
      connectorId: 9,
    });
    expect(mockAccountRequest).not.toHaveBeenCalled();
    expect(mockEnvironmentFetchJson).toHaveBeenCalledWith({
      environmentId: "env-1",
      pathname: "/api/manager/connectors/notion?connector_id=9&account=UNO",
      method: "DELETE",
    });
  });
});
