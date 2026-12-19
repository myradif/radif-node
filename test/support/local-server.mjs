import { createServer } from 'node:http';

/**
 * A local HTTP server that answers scripted responses in order and records every request.
 * A response `{ dropConnection: true }` closes the socket without answering; `{ cutOffBody: true }`
 * promises 1000 bytes and closes after a few.
 */
export async function startLocalServer() {
  let scriptedResponses = [];
  let requests = [];

  const server = createServer((request, response) => {
    const bodyChunks = [];
    request.on('data', (chunk) => bodyChunks.push(chunk));
    request.on('end', () => {
      requests.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(bodyChunks).toString('utf8'),
      });
      const scripted = scriptedResponses.shift() ?? { status: 599, body: 'no scripted response left' };
      if (scripted.dropConnection) {
        request.socket.destroy();
        return;
      }
      if (scripted.cutOffBody) {
        response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1000' });
        response.write('{"id":"6f0b', () => request.socket.destroy());
        return;
      }
      setTimeout(() => {
        response.writeHead(scripted.status, {
          'Content-Type': scripted.contentType ?? 'application/json',
          ...(scripted.location === undefined ? {} : { Location: scripted.location }),
        });
        response.end(scripted.body);
      }, scripted.delayMilliseconds ?? 0);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}/api/v1`,
    script(responses) {
      scriptedResponses = [...responses];
      requests = [];
    },
    requests: () => requests,
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

/** A local port nothing listens on. */
export async function closedPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}
