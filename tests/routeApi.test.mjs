import test from 'node:test';
import assert from 'node:assert/strict';

import { GET } from '../src/app/api/route/route.ts';

const originalFetch = globalThis.fetch;

function stubOsrmFetch(requests) {
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    return new Response(
      JSON.stringify({
        code: 'Ok',
        routes: [
          {
            geometry: {
              type: 'LineString',
              coordinates: [
                [30.0, 50.0],
                [30.1, 50.0],
              ],
            },
            duration: 600,
            distance: 7000,
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
}

test('route API: без waypoint передає OSRM координати lon1,lat1;lon2,lat2', async () => {
  const requests = [];
  stubOsrmFetch(requests);
  try {
    const response = await GET(
      new Request('http://localhost/api/route?lon1=30&lat1=50&lon2=31&lat2=50.5'),
    );
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.ok(
      requests[0].startsWith('https://router.project-osrm.org/route/v1/driving/30,50;31,50.5?'),
      requests[0],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('route API: viaLon/viaLat додає waypoint {lon1},{lat1};{via};{lon2},{lat2}', async () => {
  const requests = [];
  stubOsrmFetch(requests);
  try {
    const response = await GET(
      new Request(
        'http://localhost/api/route?lon1=30&lat1=50&lon2=31&lat2=50.5&viaLon=30.5&viaLat=50.25',
      ),
    );
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.ok(
      requests[0].includes(
        '/route/v1/driving/30,50;30.5,50.25;31,50.5?',
      ),
      requests[0],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function makeOsrmRoute(distance, duration, coordinates = [[30, 50], [31, 50.5]]) {
  return {
    geometry: { type: 'LineString', coordinates },
    duration,
    distance,
  };
}

test('route API: extended=true для маршруту >40 км запускає 2 via-запити, об’єднує, дедуплікує й сортує', async () => {
  const requests = [];
  let callIndex = 0;
  globalThis.fetch = async (url) => {
    const href = String(url);
    requests.push(href);
    const index = callIndex;
    callIndex += 1;

    const routesByCall = {
      0: [
        makeOsrmRoute(150000, 8000),
        makeOsrmRoute(130000, 7000),
      ],
      1: [makeOsrmRoute(140000, 7500)],
      2: [
        makeOsrmRoute(130100, 7004),
        makeOsrmRoute(145000, 7600),
      ],
    };
    const body = { code: 'Ok', routes: routesByCall[index] ?? [] };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const response = await GET(
      new Request(
        'http://localhost/api/route?lon1=30&lat1=50&lon2=31&lat2=50.5&extended=true',
      ),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(requests.length, 3);
    assert.match(requests[0], /alternatives=3/);
    assert.match(requests[0], /overview=full/);
    assert.match(requests[0], /geometries=geojson/);

    for (const viaRequest of requests.slice(1)) {
      const pathAndQuery = viaRequest.split('/route/v1/driving/')[1];
      const [path, query] = pathAndQuery.split('?');
      assert.equal(path.split(';').length, 3, viaRequest);
      const params = new URLSearchParams(query);
      assert.equal(params.get('overview'), 'full');
      assert.equal(params.get('geometries'), 'geojson');
    }

    assert.deepEqual(
      body.routes.map((route) => route.distance),
      [130000, 140000, 145000, 150000],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('route API: extended=true для маршруту <=40 км не робить via-запитів', async () => {
  const requests = [];
  let callIndex = 0;
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    callIndex += 1;
    return new Response(
      JSON.stringify({
        code: 'Ok',
        routes: [makeOsrmRoute(14000, 900, [[30, 50], [30.2, 50]])],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const response = await GET(
      new Request(
        'http://localhost/api/route?lon1=30&lat1=50&lon2=30.2&lat2=50&extended=true',
      ),
    );
    assert.equal(response.status, 200);
    assert.equal(callIndex, 1);
    assert.equal(requests.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('route API: помилка/timeout via-запиту не ламає базову відповідь', async () => {
  const requests = [];
  let callIndex = 0;
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    const index = callIndex;
    callIndex += 1;
    if (index === 1) throw new Error('via timeout');
    if (index === 2) return new Response('upstream error', { status: 500 });

    return new Response(
      JSON.stringify({
        code: 'Ok',
        routes: [makeOsrmRoute(130000, 7000)],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const response = await GET(
      new Request(
        'http://localhost/api/route?lon1=30&lat1=50&lon2=31&lat2=50.5&extended=true',
      ),
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(requests.length, 3);
    assert.deepEqual(
      body.routes.map((route) => route.distance),
      [130000],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('route API: некоректний waypoint повертає 400 без запиту до OSRM', async () => {
  const requests = [];
  stubOsrmFetch(requests);
  try {
    for (const query of [
      'lon1=30&lat1=50&lon2=31&lat2=50.5&viaLon=30.5',
      'lon1=30&lat1=50&lon2=31&lat2=50.5&viaLat=50.25',
      'lon1=30&lat1=50&lon2=31&lat2=50.5&viaLon=abc&viaLat=50.25',
      'lon1=30&lat1=50&lon2=31&lat2=50.5&viaLon=30.5&viaLat=95',
    ]) {
      const response = await GET(new Request(`http://localhost/api/route?${query}`));
      assert.equal(response.status, 400, query);
    }
    assert.equal(requests.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
