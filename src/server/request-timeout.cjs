// Preloaded by the web container (Dockerfile CMD: node --require ./request-timeout.cjs server.js). Node's HTTP server
// ends any request after 5 minutes (`requestTimeout`), and Next.js' standalone server offers no option for it. A
// recording (012) may take up to 100 MB over a weak mobile uplink: the browser gives it 30 s + 40 ms per kB, about
// 71 minutes, so the server allows 75 for the two uploads, which know the member before they read the body. Every other
// request keeps Node's 5 minutes. Headers must still arrive within the default 60 s (`headersTimeout`).
// eslint-disable-next-line @typescript-eslint/no-require-imports -- preloaded with --require before server.js, so CommonJS
const http = require("node:http");

const REQUEST_TIMEOUT_MS = 75 * 60 * 1000;
const USUAL_TIMEOUT_MS = 5 * 60 * 1000;
const DRAIN_MS = 5_000;
const UPLOADS = /^\/api\/(?:recordings|voice-notes)(?:\?|$)/;
const createServer = http.createServer;
http.createServer = function (...args) {
  const server = createServer.apply(this, args);
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.on("request", (request, response) => {
    // Answered before all of it came (no session, too large): the rest is not waited for.
    response.once("finish", () => setTimeout(() => request.complete || request.destroy(), module.exports.DRAIN_MS).unref());
    if (UPLOADS.test(request.url)) return;
    // Only the sending of the request is timed: an answer may stream for longer.
    const timer = setTimeout(() => request.complete || request.destroy(), module.exports.USUAL_TIMEOUT_MS).unref();
    request.once("close", () => clearTimeout(timer));
  });
  return server;
};
module.exports = { REQUEST_TIMEOUT_MS, USUAL_TIMEOUT_MS, DRAIN_MS };
