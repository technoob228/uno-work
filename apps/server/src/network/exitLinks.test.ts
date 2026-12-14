import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type SingBoxOutbound,
  exitLinkProtocolOf,
  parseExitLink,
  unsupportedLinkReason,
} from "./exitLinks.ts";
import { singBoxConfig } from "./singBox.ts";

// Made-up keys and passwords: the shapes are real, the values aren't.
const UUID = "3f9a1c2e-7b4d-4e8a-9c61-2d5f8e0b7a13";
const PBK = "Xq3pT8vK2mN7wR4yB9cF1hJ6sL0dG5aE8uZ-iO_tPkM";
const SID = "6ba85179e30d4fc2";

const REALITY =
  `vless://${UUID}@203.0.113.10:443?encryption=none&flow=xtls-rprx-vision&security=reality` +
  `&sni=www.microsoft.com&fp=chrome&pbk=${PBK}&sid=${SID}&type=tcp&headerType=none` +
  `#%F0%9F%87%A9%F0%9F%87%AA%20Germany`;

function ok(link: string) {
  const result = parseExitLink(link);
  if (!result.ok) throw new Error(`expected ok, got: ${result.reason}`);
  return result.link;
}

function reasonOf(link: string): string {
  const result = parseExitLink(link);
  if (result.ok) throw new Error("expected a refusal");
  return result.reason;
}

describe("exitLinkProtocolOf", () => {
  it("knows the four kinds by scheme, and nothing else", () => {
    expect(exitLinkProtocolOf(REALITY)).toBe("vless");
    expect(exitLinkProtocolOf("  hy2://pw@h.example:443")).toBe("hysteria2");
    expect(exitLinkProtocolOf("HYSTERIA2://pw@h.example:443")).toBe("hysteria2");
    expect(exitLinkProtocolOf("ss://abc@h.example:1")).toBe("shadowsocks");
    expect(exitLinkProtocolOf("trojan://pw@h.example:443")).toBe("trojan");
    expect(exitLinkProtocolOf("[Interface]\nPrivateKey = x")).toBeNull();
    expect(exitLinkProtocolOf("vmess://eyJ2IjoiMiJ9")).toBeNull();
    expect(exitLinkProtocolOf("socks5://u:p@h:1080")).toBeNull();
  });

  it("names links Uno can't use, but leaves proxies and configs to their own paths", () => {
    expect(unsupportedLinkReason("vmess://eyJ2IjoiMiJ9")).toBe("Uno can't use VMess yet.");
    expect(unsupportedLinkReason("tuic://u:p@h:443")).toBe("Uno can't use TUIC yet.");
    expect(unsupportedLinkReason("foo://bar")).toMatch(/^Uno can't use foo:\/\/ links\./);
    expect(unsupportedLinkReason("socks5://u:p@h:1080")).toBeNull();
    expect(unsupportedLinkReason("https://proxy.example:443")).toBeNull();
    expect(unsupportedLinkReason("[Interface]")).toBeNull();
    expect(unsupportedLinkReason(REALITY)).toBeNull();
  });
});

describe("parseExitLink: VLESS", () => {
  it("turns a Reality link (pbk, sid, sni, fp, flow) into a sing-box outbound", () => {
    const link = ok(REALITY);
    expect(link.protocol).toBe("vless");
    expect(link.label).toBe("🇩🇪 Germany");
    expect(link.server).toBe("203.0.113.10");
    expect(link.outbound).toEqual({
      type: "vless",
      server: "203.0.113.10",
      server_port: 443,
      uuid: UUID,
      flow: "xtls-rprx-vision",
      packet_encoding: "xudp",
      tls: {
        enabled: true,
        server_name: "www.microsoft.com",
        utls: { enabled: true, fingerprint: "chrome" },
        reality: { enabled: true, public_key: PBK, short_id: SID },
      },
    });
    expect(link.secrets).toEqual(expect.arrayContaining([REALITY, UUID, SID]));
  });

  it("gives Reality a browser fingerprint when the link has none", () => {
    const link = ok(REALITY.replace("&fp=chrome", ""));
    expect(link.outbound.type === "vless" && link.outbound.tls?.utls).toEqual({
      enabled: true,
      fingerprint: "chrome",
    });
  });

  it("reads WebSocket over TLS with early data in the path", () => {
    const link = ok(
      `vless://${UUID}@cdn.example.com:443?encryption=none&security=tls&sni=cdn.example.com` +
        `&type=ws&host=cdn.example.com&path=%2Fws%3Fed%3D2048&alpn=h2%2Chttp%2F1.1#ws`,
    );
    expect(link.outbound).toMatchObject({
      tls: { enabled: true, server_name: "cdn.example.com", alpn: ["h2", "http/1.1"] },
      transport: {
        type: "ws",
        path: "/ws",
        headers: { Host: "cdn.example.com" },
        max_early_data: 2048,
        early_data_header_name: "Sec-WebSocket-Protocol",
      },
    });
  });

  it("reads gRPC and HTTPUpgrade transports", () => {
    expect(
      ok(`vless://${UUID}@g.example:443?security=tls&type=grpc&serviceName=tun#g`).outbound,
    ).toMatchObject({ transport: { type: "grpc", service_name: "tun" } });
    expect(
      ok(`vless://${UUID}@g.example:80?type=httpupgrade&host=g.example&path=%2Fup`).outbound,
    ).toMatchObject({ transport: { type: "httpupgrade", host: "g.example", path: "/up" } });
  });

  it("takes an IPv6 server and falls back to the host as the name", () => {
    const link = ok(`vless://${UUID}@[2001:db8::7]:8443?security=none`);
    expect(link.server).toBe("2001:db8::7");
    expect(link.label).toBe("2001:db8::7");
    expect(link.outbound).toMatchObject({ server: "2001:db8::7", server_port: 8443 });
  });

  it("refuses what sing-box can't carry, in one sentence without the secrets", () => {
    const cases = [
      [REALITY.replace(`pbk=${PBK}`, "pbk="), /Reality key/],
      [REALITY.replace("&sni=www.microsoft.com", ""), /server name/],
      [REALITY.replace(UUID, "not-a-uuid"), /isn't a UUID/],
      [REALITY.replace(":443?", "?"), /valid port/],
      [`vless://${UUID}@x.example:443?security=tls&type=xhttp`, /XHTTP/],
      [`vless://${UUID}@x.example:443?security=tls&type=kcp`, /"kcp" transport/],
      [
        `vless://${UUID}@x.example:443?encryption=mlkem768x25519plus.native.0rtt.abc`,
        /VLESS encryption/,
      ],
      [`vless://${UUID}@x.example:443?security=tls&fp=netscape`, /fingerprint/],
    ] as const;
    for (const [link, pattern] of cases) {
      const reason = reasonOf(link);
      expect(reason).toMatch(pattern);
      expect(reason).not.toContain(UUID);
      expect(reason).not.toContain(PBK);
      expect(reason.split(". ").length).toBe(1);
    }
  });
});

describe("parseExitLink: Hysteria2", () => {
  it("reads auth, sni, salamander obfuscation and insecure", () => {
    const link = ok(
      "hysteria2://letmein-42@hy.example.net:8443/?sni=hy.example.net&obfs=salamander" +
        "&obfs-password=gawr-obfs&insecure=1#Hy%20NL",
    );
    expect(link.protocol).toBe("hysteria2");
    expect(link.label).toBe("Hy NL");
    expect(link.outbound).toEqual({
      type: "hysteria2",
      server: "hy.example.net",
      server_port: 8443,
      password: "letmein-42",
      obfs: { type: "salamander", password: "gawr-obfs" },
      tls: { enabled: true, server_name: "hy.example.net", insecure: true },
    });
    expect(link.secrets).toEqual(expect.arrayContaining(["letmein-42", "gawr-obfs"]));
  });

  it("takes hy2:// and port hopping", () => {
    const link = ok("hy2://pw@198.51.100.20:443,20000-30000/?sni=a.example");
    expect(link.outbound).toMatchObject({
      type: "hysteria2",
      server_ports: ["443:443", "20000:30000"],
      tls: { server_name: "a.example" },
    });
    expect(link.outbound).not.toHaveProperty("server_port");
    expect(ok("hy2://pw@198.51.100.20:443?mport=5000-6000").outbound).toMatchObject({
      server_ports: ["443:443", "5000:6000"],
    });
  });

  it("takes user:pass auth as one string", () => {
    expect(ok("hy2://alice:s3cret@h.example:443").outbound).toMatchObject({
      password: "alice:s3cret",
    });
  });

  it("never trusts any certificate when the link pins one Uno can't check", () => {
    const link = ok("hy2://pw@h.example:443?insecure=1&pinSHA256=AB:CD:EF");
    expect(link.outbound.type === "hysteria2" && link.outbound.tls.insecure).toBeFalsy();
  });

  it("refuses broken ports and unknown obfuscation", () => {
    expect(reasonOf("hy2://pw@h.example:99999")).toMatch(/valid port/);
    expect(reasonOf("hy2://pw@h.example:443,3000-2000")).toMatch(/port range/);
    expect(reasonOf("hy2://pw@h.example:443?obfs=fancy")).toMatch(/"fancy" obfuscation/);
    expect(reasonOf("hy2://pw@h.example:443?obfs=salamander")).toMatch(/obfuscation password/);
  });
});

describe("parseExitLink: Shadowsocks", () => {
  it("reads SIP002 with base64url user info", () => {
    const link = ok(
      "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTpzcy10ZXN0LXBhc3M@198.51.100.7:8388#Office%20SS",
    );
    expect(link.protocol).toBe("shadowsocks");
    expect(link.label).toBe("Office SS");
    expect(link.outbound).toEqual({
      type: "shadowsocks",
      server: "198.51.100.7",
      server_port: 8388,
      method: "chacha20-ietf-poly1305",
      password: "ss-test-pass",
    });
    expect(link.secrets).toContain("ss-test-pass");
  });

  it("reads SIP002 with a plain 2022 cipher and a percent-encoded key", () => {
    const link = ok(
      "ss://2022-blake3-aes-256-gcm:YctPZ6U7xPPcU%2Bgp3u%2BOHzLOGUkMRdkVIiq9%2B%2BpB0w0%3D@198.51.100.8:443#ss22",
    );
    expect(link.outbound).toMatchObject({
      method: "2022-blake3-aes-256-gcm",
      password: "YctPZ6U7xPPcU+gp3u+OHzLOGUkMRdkVIiq9++pB0w0=",
    });
  });

  it("reads the old all-base64 form", () => {
    const link = ok("ss://YWVzLTI1Ni1nY206bGVnYWN5LXBhc3MtNDJAMTk4LjUxLjEwMC45OjgzODk=#old");
    expect(link.outbound).toEqual({
      type: "shadowsocks",
      server: "198.51.100.9",
      server_port: 8389,
      method: "aes-256-gcm",
      password: "legacy-pass-42",
    });
    expect(link.label).toBe("old");
  });

  it("reads the obfs and v2ray plugins", () => {
    const link = ok(
      "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTpzcy10ZXN0LXBhc3M@198.51.100.7:8388/" +
        "?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dexample.com#p",
    );
    expect(link.outbound).toMatchObject({
      plugin: "obfs-local",
      plugin_opts: "obfs=http;obfs-host=example.com",
    });
    expect(
      reasonOf(
        "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTpzcy10ZXN0LXBhc3M@h.example:1?plugin=kcptun%3Bkey%3Dx",
      ),
    ).toMatch(/"kcptun" plugin/);
  });

  it("refuses unknown ciphers and unreadable links without echoing them", () => {
    const reason = reasonOf("ss://Zm9vYmFyOnNlY3JldC1wdw@h.example:8388");
    expect(reason).toMatch(/"foobar" cipher/);
    expect(reason).not.toContain("secret-pw");
    expect(reasonOf("ss://%%%")).toMatch(/can't be read/);
  });
});

describe("parseExitLink: Trojan", () => {
  it("reads password, TLS and WebSocket; TLS is on by default", () => {
    const link = ok(
      "trojan://p%40ss-word@trojan.example.org:443?security=tls&sni=trojan.example.org" +
        "&type=ws&path=%2Ftr&allowInsecure=0#T",
    );
    expect(link.outbound).toEqual({
      type: "trojan",
      server: "trojan.example.org",
      server_port: 443,
      password: "p@ss-word",
      tls: { enabled: true, server_name: "trojan.example.org" },
      transport: { type: "ws", path: "/tr" },
    });
    expect(ok("trojan://pw@t.example").outbound).toMatchObject({
      server_port: 443,
      tls: { enabled: true, server_name: "t.example" },
    });
  });

  it("can ride Reality too", () => {
    expect(
      ok(`trojan://pw@t.example:443?security=reality&sni=www.apple.com&pbk=${PBK}`).outbound,
    ).toMatchObject({ tls: { reality: { enabled: true, public_key: PBK } } });
  });

  it("refuses a link without a password", () => {
    expect(reasonOf("trojan://@t.example:443")).toMatch(/no password/);
  });
});

describe("parseExitLink: what isn't one link", () => {
  it("asks for one link at a time, and refuses other kinds in a sentence", () => {
    expect(reasonOf(`${REALITY}\n${REALITY}`)).toBe("Paste one link at a time.");
    expect(reasonOf("vmess://eyJ2IjoiMiJ9")).toBe("Uno can't use VMess yet.");
    expect(reasonOf("hello world")).toMatch(/spaces/);
    expect(reasonOf("just-text")).toBe("This isn't a link Uno can use.");
  });

  it("cuts long names to the label limit", () => {
    expect(ok(`${REALITY.split("#")[0]}#${"x".repeat(200)}`).label.length).toBeLessThanOrEqual(64);
  });
});

/**
 * The outbounds above, checked by sing-box itself (`sing-box check`). Runs
 * when UNO_SINGBOX_BIN points at a sing-box binary; skipped otherwise.
 */
const singBoxBin = process.env["UNO_SINGBOX_BIN"];
describe.skipIf(!singBoxBin)("sing-box takes every outbound", () => {
  const links = [
    REALITY,
    `vless://${UUID}@cdn.example.com:443?security=tls&type=ws&host=cdn.example.com&path=%2Fws%3Fed%3D2048`,
    `vless://${UUID}@g.example:443?security=tls&type=grpc&serviceName=tun`,
    `vless://${UUID}@g.example:80?type=httpupgrade&path=%2Fup`,
    "hysteria2://pw@hy.example.net:8443/?sni=hy.example.net&obfs=salamander&obfs-password=o&insecure=1",
    "hy2://pw@198.51.100.20:443,20000-30000/?sni=a.example",
    "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTpzcy10ZXN0LXBhc3M@198.51.100.7:8388",
    "ss://2022-blake3-aes-256-gcm:YctPZ6U7xPPcU%2Bgp3u%2BOHzLOGUkMRdkVIiq9%2B%2BpB0w0%3D@198.51.100.8:443",
    "ss://Y2hhY2hhMjAtaWV0Zi1wb2x5MTMwNTpzcy10ZXN0LXBhc3M@198.51.100.7:8388/?plugin=obfs-local%3Bobfs%3Dhttp",
    "trojan://pw@t.example:443?type=ws&path=%2Ftr",
    `trojan://pw@t.example:443?security=reality&sni=www.apple.com&pbk=${PBK}`,
  ];
  it.each(links)("%s", (text) => {
    const outbound: SingBoxOutbound = ok(text).outbound;
    const dir = mkdtempSync(join(tmpdir(), "sb-check-"));
    try {
      const path = join(dir, "c.json");
      writeFileSync(path, JSON.stringify(singBoxConfig({ outbound, port: 1, token: "t" })));
      execFileSync(singBoxBin as string, ["check", "-c", path], { stdio: "pipe" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
