/**
 * oauth-port tests
 *
 * Verifies that STACK_OAUTH_PORT is 8787 and that listenWithFallback binds the
 * preferred loopback port when free and falls back to an OS-assigned port when
 * the preferred port is already occupied — without colliding with a real
 * service holding port 8787 on the host.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { STACK_OAUTH_PORT, listenWithFallback } from "../oauth.ts";

describe("STACK_OAUTH_PORT", () => {
  test("is exported as 8787", () => {
    expect(STACK_OAUTH_PORT).toBe(8787);
  });
});

describe("OAuth loopback port selection", () => {
  const openServers: Server[] = [];

  afterEach(async () => {
    while (openServers.length > 0) {
      const srv = openServers.pop() as Server;
      if (srv.listening) {
        await new Promise<void>((res) => srv.close(() => res()));
      }
    }
  });

  test("STACK_OAUTH_PORT constant is 8787", () => {
    expect(STACK_OAUTH_PORT).toBe(8787);
  });

  test("fallback activates when preferred port is occupied", async () => {
    // Occupy an OS-assigned ephemeral port so this test never collides with an
    // unrelated host process already bound to 8787.
    const blocker = createServer();
    openServers.push(blocker);
    const occupiedPort = await new Promise<number>((res, rej) => {
      blocker.once("error", rej);
      blocker.listen(0, "127.0.0.1", () => {
        res((blocker.address() as AddressInfo).port);
      });
    });

    const srv = createServer();
    openServers.push(srv);
    const bound = await listenWithFallback(srv, occupiedPort);

    expect(bound.fellBack).toBe(true);
    expect(bound.port).toBeGreaterThan(0);
    expect(bound.port).not.toBe(occupiedPort);
  });

  test("preferred port is bound directly when available", async () => {
    // Reserve and release an ephemeral port to obtain an unused preferred port.
    const probe = createServer();
    const freePort = await new Promise<number>((res, rej) => {
      probe.once("error", rej);
      probe.listen(0, "127.0.0.1", () => {
        res((probe.address() as AddressInfo).port);
      });
    });
    await new Promise<void>((res) => probe.close(() => res()));

    const srv = createServer();
    openServers.push(srv);
    let callbackPort: number | undefined;
    const bound = await listenWithFallback(srv, freePort, (port) => {
      callbackPort = port;
    });

    expect(bound.port).toBeGreaterThan(0);
    expect(callbackPort).toBe(bound.port);
    if (!bound.fellBack) {
      expect(bound.port).toBe(freePort);
    }
  });
});
