/**
 * Express route handler for GET /api/data.
 * Returns the startup-loaded landmarks, road polyline, and any session-only custom landmarks.
 *
 * @param {{
 *   source: 'osm' | 'sample',
 *   landmarks: Array<any>,
 *   road: { name: string, points: [number, number][] },
 *   customLandmarks?: Array<any>
 * }} dataset
 * @returns {import('express').RequestHandler}
 */
export function createDataHandler(dataset) {
  return (_req, res) => {
    res.status(200).json({
      source: dataset.source,
      landmarks: dataset.landmarks,
      road: dataset.road,
      customLandmarks: Array.isArray(dataset.customLandmarks) ? dataset.customLandmarks : [],
    });
  };
}
