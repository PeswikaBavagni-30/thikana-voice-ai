import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/index.js';

async function startTestServer(options) {
  const app = createApp(options);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

describe('Thikana server (sample data fallback)', () => {
  let server;
  let baseUrl;
  let tempRoot;
  let tempDistDir;
  let tempDataDir;

  before(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-sample-'));
    tempDistDir = path.join(tempRoot, 'dist');
    tempDataDir = path.join(tempRoot, 'data');
    fs.mkdirSync(tempDistDir, { recursive: true });
    fs.mkdirSync(path.join(tempDataDir, 'sample'), { recursive: true });

    fs.writeFileSync(
      path.join(tempDistDir, 'index.html'),
      '<!doctype html><html><head><title>Thikana</title></head><body><h1>Thikana</h1></body></html>'
    );
    fs.writeFileSync(
      path.join(tempDataDir, 'sample', 'landmarks.json'),
      JSON.stringify([
        { id: 's1', type: 'petrol_pump', name: 'SAMPLE Bunk', lat: 17.25, lon: 78.39 },
      ])
    );
    fs.writeFileSync(
      path.join(tempDataDir, 'sample', 'road.json'),
      JSON.stringify({ name: 'SAMPLE Road', points: [[17.24, 78.38], [17.26, 78.40]] })
    );

    ({ server, baseUrl } = await startTestServer({
      clientDistDir: tempDistDir,
      dataDir: tempDataDir,
    }));
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('GET /api/health reports data:"sample" when OSM files are absent', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body, {
      status: 'ok',
      parser: 'offline',
      data: 'sample',
      stt: 'none',
    });
  });

  it('GET /api/data returns sample landmarks and road', async () => {
    const response = await fetch(`${baseUrl}/api/data`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.source, 'sample');
    assert.equal(body.landmarks.length, 1);
    assert.equal(body.road.name, 'SAMPLE Road');
    assert.equal(body.road.points.length, 2);
  });

  it('GET / serves the built client index.html', async () => {
    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Thikana/);
  });

  it('GET /api/unknown returns 404 JSON', async () => {
    const response = await fetch(`${baseUrl}/api/unknown`);
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.error, 'API route not found');
  });
});

describe('Thikana server (OSM data mode)', () => {
  let server;
  let baseUrl;
  let tempRoot;

  before(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-osm-'));
    const tempDistDir = path.join(tempRoot, 'dist');
    const tempDataDir = path.join(tempRoot, 'data');
    fs.mkdirSync(tempDistDir, { recursive: true });
    fs.mkdirSync(path.join(tempDataDir, 'sample'), { recursive: true });

    fs.writeFileSync(
      path.join(tempDistDir, 'index.html'),
      '<!doctype html><html><head><title>Thikana</title></head><body><h1>Thikana</h1></body></html>'
    );
    fs.writeFileSync(
      path.join(tempDataDir, 'landmarks.json'),
      JSON.stringify([
        { id: 'node/1', type: 'temple', name: 'Hanuman Temple', lat: 17.225, lon: 78.3801 },
      ])
    );
    fs.writeFileSync(
      path.join(tempDataDir, 'road.json'),
      JSON.stringify({ name: 'NH44', points: [[17.20, 78.36], [17.25, 78.40]] })
    );

    ({ server, baseUrl } = await startTestServer({
      clientDistDir: tempDistDir,
      dataDir: tempDataDir,
    }));
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('GET /api/health reports data:"osm" when data/landmarks.json and data/road.json exist', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body, {
      status: 'ok',
      parser: 'offline',
      data: 'osm',
      stt: 'none',
    });
  });

  it('GET /api/data returns OSM landmarks and road', async () => {
    const response = await fetch(`${baseUrl}/api/data`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.source, 'osm');
    assert.equal(body.landmarks[0].id, 'node/1');
    assert.equal(body.road.name, 'NH44');
  });
});
