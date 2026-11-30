/**
 * Resolves the active parser and data source metadata without requiring
 * external API keys or a .env file.
 *
 * @param {object} options
 * @param {'osm' | 'sample'} [options.dataSource]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @returns {{ status: string, parser: 'llm' | 'offline', data: 'osm' | 'sample' }}
 */
import { getSttProvider } from '../stt.js';

export function buildHealthPayload({ dataSource = 'sample', env = process.env } = {}) {
  const hasLlmKey = Boolean(env.LLM_API_KEY && env.LLM_API_KEY.trim().length > 0);

  return {
    status: 'ok',
    parser: hasLlmKey ? 'llm' : 'offline',
    data: dataSource === 'osm' ? 'osm' : 'sample',
    stt: getSttProvider(env),
  };
}

/**
 * Express route handler for GET /api/health.
 *
 * @param {object} options
 * @param {'osm' | 'sample'} [options.dataSource]
 * @returns {import('express').RequestHandler}
 */
export function createHealthHandler(options = {}) {
  return (_req, res) => {
    const payload = buildHealthPayload(options);
    res.status(200).json(payload);
  };
}
