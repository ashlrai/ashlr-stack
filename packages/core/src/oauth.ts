import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openBrowser } from "./browser.ts";
import { StackError } from "./errors.ts";

/**
 * The deterministic loopback port Stack tries first for OAuth callbacks.
 * Register `http://127.0.0.1:8787/callback` as the redirect URI in your
 * OAuth app (Supabase, GitHub, etc.) so no wildcard matching is needed.
 * Stack falls back to a random OS-assigned port only when 8787 is in use.
 */
export const STACK_OAUTH_PORT = 8787;

/**
 * Minimal OAuth PKCE helper suitable for CLI/desktop OAuth flows. Spins up a
 * localhost loopback server, opens the browser to the provider auth URL,
 * catches the callback, then exchanges the code for an access token.
 *
 * This helper is transport-only — each provider composes it with its own URLs
 * and scopes.
 */

export interface PkceFlowOptions {
  clientId: string;
  authUrl: string;
  tokenUrl: string;
  scope?: string;
  /** Additional query params for the authorize request. */
  extraAuthParams?: Record<string, string>;
  /** Human-readable label used in console prompts. */
  providerName: string;
  /** Timeout in ms. Defaults to 5 minutes. */
  timeoutMs?: number;
  /** Opens the authorize URL. Defaults to the platform browser opener. */
  openUrl?: (url: string) => void;
}

interface TokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  [key: string]: unknown;
}

export async function runPkceFlow(opts: PkceFlowOptions): Promise<TokenResponse> {
  const verifier = base64url(randomBytes(64));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));

  const { code, redirectUri } = await captureCallback({
    state,
    authUrl: opts.authUrl,
    clientId: opts.clientId,
    challenge,
    scope: opts.scope,
    extraAuthParams: opts.extraAuthParams,
    providerName: opts.providerName,
    timeoutMs: opts.timeoutMs ?? 5 * 60 * 1000,
    openUrl: opts.openUrl ?? openBrowser,
  });

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: opts.clientId,
    code_verifier: verifier,
  });

  const response = await fetch(opts.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!response.ok) {
    throw new StackError(
      "OAUTH_TOKEN_EXCHANGE_FAILED",
      `${opts.providerName} rejected the token exchange (HTTP ${response.status}).`,
    );
  }

  // A 2xx without a usable access_token would otherwise flow into the
  // provider as `Bearer undefined` and surface as a misleading "rejected" error.
  const token = (await response.json().catch(() => undefined)) as TokenResponse | undefined;
  if (typeof token?.access_token !== "string" || token.access_token.length === 0) {
    throw new StackError(
      "OAUTH_TOKEN_EXCHANGE_FAILED",
      `${opts.providerName} token response did not include an access_token.`,
    );
  }
  return token;
}

interface CaptureArgs {
  state: string;
  authUrl: string;
  clientId: string;
  challenge: string;
  scope?: string;
  extraAuthParams?: Record<string, string>;
  providerName: string;
  timeoutMs: number;
  openUrl: (url: string) => void;
}

/**
 * Bind `server` on loopback (`127.0.0.1`), preferring `preferredPort` and
 * falling back to an OS-assigned port (`0`) if `preferredPort` is in use.
 * Runs `onListening` synchronously inside the `listening` event before resolving.
 */
export function listenWithFallback(
  server: Server,
  preferredPort = STACK_OAUTH_PORT,
  onListening?: (port: number) => void,
): Promise<{ port: number; fellBack: boolean }> {
  return new Promise((resolve, reject) => {
    let fellBack = false;
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" && !fellBack && preferredPort !== 0) {
        fellBack = true;
        console.warn(`  [stack] Port ${preferredPort} in use, falling back to OS-assigned port.`);
        server.listen(0, "127.0.0.1");
        return;
      }
      server.off("error", onError);
      server.off("listening", handleListening);
      reject(
        new StackError(
          "OAUTH_SERVER_ERROR",
          `Could not start the local sign-in callback server on 127.0.0.1 (${err.code ?? err.message}), so the browser sign-in cannot finish.`,
        ),
      );
    };
    const handleListening = () => {
      server.off("error", onError);
      const { port } = server.address() as AddressInfo;
      onListening?.(port);
      resolve({ port, fellBack });
    };
    server.on("error", onError);
    server.once("listening", handleListening);
    server.listen(preferredPort, "127.0.0.1");
  });
}

async function captureCallback(args: CaptureArgs): Promise<{ code: string; redirectUri: string }> {
  // Loaded on demand: a static import of node:http pulls Node's whole HTTP
  // client stack (undici) into every CLI start, ~15ms, for a module only the
  // Supabase sign-in flow uses.
  const { createServer } = await import("node:http");
  return new Promise((resolve, reject) => {
    // Bind the port BEFORE registering the request handler. This guarantees
    // `redirectUri` is a completed string by the time any callback request
    // can possibly arrive, eliminating the race where an adversary-replayed
    // callback could land with `redirectUri === ""`.
    const server = createServer();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    server.on("close", clearTimer);

    // Close the listener and drain keep-alive sockets before settling so a
    // back-to-back flow on port 8787 never hits a half-closed server or stale
    // keep-alive connection (notably under Bun 1.2.0's node:http).
    const shutdownAndSettle = (settle: () => void) => {
      clearTimer();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        settle();
      };
      try {
        // Call closeAllConnections() BEFORE close(): in Bun 1.2.0's node:http,
        // close() clears the internal server handle and calls stop(false), making
        // a subsequent closeAllConnections() a no-op; calling it first runs
        // stop(true) so port 8787 is released immediately.
        server.closeAllConnections?.();
        server.close(done);
      } catch {
        done();
      }
    };

    listenWithFallback(server, STACK_OAUTH_PORT, (port) => {
      const redirectUri = `http://127.0.0.1:${port}/callback`;

      // Start the auth deadline only once the callback listener is bound so
      // slow port binding or fallback never races timeoutMs or closes an
      // unlistening server.
      timer = setTimeout(() => {
        shutdownAndSettle(() =>
          reject(new StackError("OAUTH_TIMEOUT", `${args.providerName} auth timed out.`)),
        );
      }, args.timeoutMs);

      server.on("request", (req, res) => {
        if (!req.url) {
          res.writeHead(400, { connection: "close" }).end();
          return;
        }
        if (req.url !== "/callback" && !req.url.startsWith("/callback?")) {
          res.writeHead(404, { connection: "close" }).end();
          return;
        }
        const params = new URLSearchParams(req.url.slice("/callback".length));
        const receivedState = params.get("state");
        if (receivedState !== args.state) {
          // Another tab or an earlier sign-in must not settle this flow.
          res
            .writeHead(400, { "content-type": "text/html", connection: "close" })
            .end(htmlPage("error"));
          return;
        }
        const code = params.get("code");
        const error = params.get("error");
        if (error || !code) {
          const failure = error
            ? new StackError(
                "OAUTH_DENIED",
                `${args.providerName} auth denied${error === "access_denied" ? " (access_denied)" : ""}.`,
              )
            : new StackError(
                "OAUTH_STATE_MISMATCH",
                `The ${args.providerName} sign-in page came back without an authorization code, so nothing was stored.`,
              );
          res
            .writeHead(400, { "content-type": "text/html", connection: "close" })
            .end(htmlPage("error"));
          // Do not rely on res.end()'s callback (Bun 1.2.0 intermittently drops it);
          // let the response flush on the current tick, then close and settle.
          setTimeout(() => shutdownAndSettle(() => reject(failure)), 0);
          return;
        }
        res
          .writeHead(200, { "content-type": "text/html", connection: "close" })
          .end(htmlPage("ok"));
        setTimeout(() => shutdownAndSettle(() => resolve({ code, redirectUri })), 0);
      });

      const params = new URLSearchParams({
        ...args.extraAuthParams,
        response_type: "code",
        client_id: args.clientId,
        redirect_uri: redirectUri,
        state: args.state,
        code_challenge: args.challenge,
        code_challenge_method: "S256",
        ...(args.scope ? { scope: args.scope } : {}),
      });
      const authorizeUrl = `${args.authUrl}?${params.toString()}`;

      console.log(`\n  Opening ${args.providerName} in your browser…`);
      console.log(`  If nothing happens, visit:\n    ${authorizeUrl}\n`);
      // The link above is also usable when a host-provided opener fails.
      void Promise.resolve()
        .then(() => args.openUrl(authorizeUrl))
        .catch(() => {});
    }).catch((err) => {
      clearTimer();
      reject(err);
    });
  });
}

function base64url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function htmlPage(kind: "ok" | "error"): string {
  const title = kind === "ok" ? "Sign-in complete" : "Sign-in failed";
  const body =
    kind === "ok"
      ? "You can close this tab and return to your terminal to finish setup."
      : "Return to your terminal for the current sign-in link or next steps.";
  return `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>html,body{height:100%;margin:0;font-family:ui-sans-serif,system-ui,-apple-system}main{display:grid;place-items:center;height:100%}section{max-width:420px;padding:32px;border-radius:12px;background:#fafafa;border:1px solid #eee}h1{font-size:18px;margin:0 0 8px}p{margin:0;color:#555;line-height:1.5}</style>
<main><section><h1>${title}</h1><p>${body}</p></section></main>`;
}
