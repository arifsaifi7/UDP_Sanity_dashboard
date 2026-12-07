import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  timeout: 25000,
});

export function requestError(err: any, fallback = 'This page took too long to load. Retry.') {
  if (err?.code === 'ECONNABORTED' || err?.message === 'Network Error') {
    return 'The server was busy and did not answer in time. Retry.';
  }
  return err?.response?.data?.error || err?.message || fallback;
}

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('udp_token');
  if (token) {
    config.headers = config.headers || {};
    (config.headers as any).Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (r) => r,
  (err) => {
    if (err?.response?.status === 401) {
      localStorage.removeItem('udp_token');
      localStorage.removeItem('udp_user');
      if (!location.pathname.startsWith('/login')) {
        location.href = '/login';
      }
    }
    return Promise.reject(err);
  }
);

export default api;
