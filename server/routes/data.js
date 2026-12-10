import { getCorridor, listCorridors } from '../corridors.js';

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
export function createDataHandler(defaultDataset) {
  return (req, res) => {
    const dataset = (req.query?.corridor && getCorridor(req.query.corridor)) || defaultDataset;
    res.status(200).json({
      corridorId: dataset.id || null,
      corridorName: dataset.name || dataset.road?.name,
      corridors: listCorridors(),
      source: dataset.source,
      landmarks: dataset.landmarks,
      road: dataset.road,
      customLandmarks: Array.isArray(dataset.customLandmarks) ? dataset.customLandmarks : [],
    });
  };
}
