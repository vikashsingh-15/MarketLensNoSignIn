import axios from 'axios';

const configuredApiUrl = import.meta.env.VITE_API_URL as string | undefined;
const isLocalPage = typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
const configuredPointsToLocal = !!configuredApiUrl && /localhost|127\.0\.0\.1/.test(configuredApiUrl);
// Same-origin API when the client is served by the API server (for example on Render).
const baseURL = configuredApiUrl && (isLocalPage || !configuredPointsToLocal)
  ? configuredApiUrl
  : isLocalPage ? 'http://localhost:8000/api' : '/api';

export const api = axios.create({
  baseURL,
  withCredentials: true,
  timeout: 20_000,
});

export function getApiErrorMessage(error: unknown, fallback: string) {
  if (!axios.isAxiosError<{ message?: string }>(error)) return fallback;
  return error.response?.data?.message || fallback;
}
