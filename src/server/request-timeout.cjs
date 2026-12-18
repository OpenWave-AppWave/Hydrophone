// Preloaded by the web container (Dockerfile CMD: node --require ./request-timeout.cjs server.js). Node's HTTP server
// ends any request after 5 minutes (`requestTimeout`), and Next.js' standalone server offers no option for it. A
// recording (012) may take up to 100 MB over a weak mobile uplink: the browser gives it 30 s + 40 ms per kB, about
// 71 minutes, so the server allows 75. Headers must still arrive within the default 60 s (`headersTimeout`).
// eslint-disable-next-line @typescript-eslint/no-require-imports -- preloaded with --require before server.js, so CommonJS
const http = require("node:http");

const REQUEST_TIMEOUT_MS = 75 * 60 * 1000;
const createServer = http.createServer;
http.createServer = function (...args) {
  const server = createServer.apply(this, args);
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  return server;
};
module.exports = { REQUEST_TIMEOUT_MS };
