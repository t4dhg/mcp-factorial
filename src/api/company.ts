/**
 * The company the credential belongs to
 */

import { fetchList } from '../http-client.js';
import { cached, CACHE_TTL } from '../cache.js';
import { ENDPOINTS } from '../endpoints.js';

/** The company's ID, which some documented requests need in their body */
export async function getCompanyId(): Promise<string> {
  const [credential] = await cached(
    'credentials',
    () => fetchList<{ company_id?: string | number }>(ENDPOINTS.credentials),
    CACHE_TTL.locations
  );
  if (!credential?.company_id) {
    throw new Error('Factorial does not say which company this credential belongs to');
  }
  return String(credential.company_id);
}
