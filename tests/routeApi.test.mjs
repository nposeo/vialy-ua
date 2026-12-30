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
