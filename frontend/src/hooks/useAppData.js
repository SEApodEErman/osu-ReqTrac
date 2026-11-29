import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';

const ROW_REFRESH_BATCH_SIZE = 400;
const REQUESTS_URL = '/api/requests?view=summary';

// Owns the data every screen reads. Refreshes are coalesced: while one
// request-list fetch is running, further refresh calls share it and trigger a
// single follow-up fetch instead of stacking up.
export function useAppData({ onSettingsLoaded } = {}) {
  const [requests, setRequests] = useState([]);
  const [requestsLoaded, setRequestsLoaded] = useState(false);
  const [requestsError, setRequestsError] = useState(null);
  const [stats, setStats] = useState(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsCategoryId, setStatsCategoryIdState] = useState('all');
  const [settings, setSettings] = useState(null);
  const [categories, setCategories] = useState([]);
  const [tags, setTags] = useState([]);

  const requestsInflightRef = useRef(null);
  const requestsAgainRef = useRef(false);
  const listReadsRef = useRef(Promise.resolve());
  const statsCategoryRef = useRef('all');
  const statsRequestRef = useRef(0);
  const onSettingsLoadedRef = useRef(onSettingsLoaded);
  onSettingsLoadedRef.current = onSettingsLoaded;

  const queueListRead = useCallback((read) => {
    const result = listReadsRef.current.then(read);
    listReadsRef.current = result.catch(() => {});
    return result;
  }, []);

  const refreshRequests = useCallback(() => {
    if (requestsInflightRef.current) {
      requestsAgainRef.current = true;
      return requestsInflightRef.current;
    }
    const run = async () => {
      let loaded = false;
      do {
        requestsAgainRef.current = false;
        try {
          const data = await api.get(REQUESTS_URL);
          setRequests(Array.isArray(data) ? data : []);
          setRequestsLoaded(true);
          setRequestsError(null);
          loaded = true;
        } catch (error) {
          console.error('Failed to load requests:', error);
          setRequestsError(error);
          loaded = false;
        }
      } while (requestsAgainRef.current);
      return loaded;
    };
    requestsInflightRef.current = queueListRead(run).finally(() => {
      requestsInflightRef.current = null;
    });
    return requestsInflightRef.current;
  }, [queueListRead]);

  // Re-read only the given rows (merging them into the list) instead of the
  // whole library. Rows the server no longer returns were deleted.
  const refreshRequestsById = useCallback(async (ids) => {
    const wanted = [...new Set((ids || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
    if (wanted.length === 0) return true;
    try {
      await queueListRead(async () => {
        const byId = new Map();
        for (let offset = 0; offset < wanted.length; offset += ROW_REFRESH_BATCH_SIZE) {
          const batch = wanted.slice(offset, offset + ROW_REFRESH_BATCH_SIZE);
          for (const row of await api.get(`${REQUESTS_URL}&ids=${batch.join(',')}`)) byId.set(row.id, row);
        }
        const wantedSet = new Set(wanted);
        setRequests((current) => {
          const present = new Set();
          const merged = [];
          for (const request of current) {
            if (!wantedSet.has(request.id)) {
              merged.push(request);
            } else if (byId.has(request.id)) {
              present.add(request.id);
              merged.push(byId.get(request.id));
            }
          }
          const added = [...byId.values()].filter(row => !present.has(row.id));
          return added.length ? [...added, ...merged] : merged;
        });
      });
      return true;
    } catch (error) {
      console.error('Failed to refresh requests:', error);
      return refreshRequests();
    }
  }, [queueListRead, refreshRequests]);

  const removeRequestsLocally = useCallback((ids) => {
    const idSet = new Set(ids);
    setRequests(current => current.filter(request => !idSet.has(request.id)));
  }, []);

  const refreshStats = useCallback(async (categoryId = statsCategoryRef.current) => {
    const requestId = ++statsRequestRef.current;
    const query = categoryId === 'all' ? '' : `?categoryId=${encodeURIComponent(categoryId)}`;
    setStatsLoading(true);
    try {
      const data = await api.get(`/api/stats${query}`);
      if (requestId === statsRequestRef.current) setStats(data);
    } catch (error) {
      console.error('Failed to load statistics:', error);
    } finally {
      if (requestId === statsRequestRef.current) setStatsLoading(false);
    }
  }, []);

  const setStatsCategoryId = useCallback((categoryId) => {
    const normalized = categoryId === 'all' ? 'all' : String(categoryId);
    statsCategoryRef.current = normalized;
    setStatsCategoryIdState(normalized);
    void refreshStats(normalized);
  }, [refreshStats]);

  const refreshSettings = useCallback(async () => {
    try {
      const data = await api.get('/api/settings');
      setSettings(data);
      onSettingsLoadedRef.current?.(data);
      return data;
    } catch (error) {
      console.error('Failed to load settings:', error);
      return null;
    }
  }, []);

  const refreshCatalogs = useCallback(async () => {
    const [categoriesResult, tagsResult] = await Promise.allSettled([api.get('/api/categories'), api.get('/api/tags')]);
    if (categoriesResult.status === 'fulfilled') setCategories(categoriesResult.value || []);
    if (tagsResult.status === 'fulfilled') setTags(tagsResult.value || []);
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshRequests(), refreshStats(), refreshSettings(), refreshCatalogs()]);
  }, [refreshCatalogs, refreshRequests, refreshSettings, refreshStats]);

  // Apply a change to rows immediately; the caller refreshes from the server after.
  const patchRequestsLocally = useCallback((ids, patch) => {
    const idSet = new Set(ids);
    setRequests(current => current.map(request => (idSet.has(request.id)
      ? { ...request, ...(typeof patch === 'function' ? patch(request) : patch) }
      : request)));
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Drop a dashboard category filter that no longer exists.
  useEffect(() => {
    if (statsCategoryId === 'all' || categories.length === 0) return;
    if (!categories.some(category => String(category.id) === statsCategoryId)) setStatsCategoryId('all');
  }, [categories, setStatsCategoryId, statsCategoryId]);

  return {
    requests,
    requestsLoaded,
    requestsError,
    stats,
    statsLoading,
    statsCategoryId,
    settings,
    categories,
    tags,
    setStatsCategoryId,
    refreshRequests,
    refreshRequestsById,
    removeRequestsLocally,
    refreshStats,
    refreshSettings,
    refreshCatalogs,
    refreshAll,
    patchRequestsLocally,
  };
}
