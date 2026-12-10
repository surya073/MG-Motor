import axios from "axios";
import { env } from "../../config/env";
import { emitAuthEvent, AUTH_EVENTS } from "./authEvents";
import { authService } from "./authService";
import { clearRequestCache } from "./requestCache";

/**
 * axiosInstance.js
 * -----------------------------------------------------------------------
 * Catalyst's Advanced I/O functions require an explicit Authorization
 * token (generated via catalyst.auth.generateAuthToken()) to resolve
 * identity server-side via catalyst.initialize(req) — the session cookie
 * alone is not sufficient for this, even though it is sufficient for
 * direct Catalyst BaaS calls. This request interceptor attaches that
 * token to every outgoing call. Tokens are short-lived (1hr per
 * Catalyst's docs); authService shares one in-flight request between
 * concurrent calls and reuses the token for a few minutes.
 */

const axiosInstance = axios.create({
  baseURL: env.api.baseUrl,
  timeout: env.api.timeout,
  headers: {
    "Content-Type": "application/json",
  },
  withCredentials: true,
});

axiosInstance.interceptors.request.use(async (config) => {
  // Any write may change a cached list (dealers etc.), so drop cached reads.
  if (String(config.method || "get").toLowerCase() !== "get") clearRequestCache();
  try {
    const token = await authService.generateAuthToken();
    if (token) {
      config.headers.Authorization = token;
    }
  } catch {
    // No token available — request proceeds without it; the existing
    // 401 response interceptor below will still catch the resulting
    // auth failure.
  }
  return config;
});

axiosInstance.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error?.response?.status === 401) {
      authService.clearAuthTokenCache();
      emitAuthEvent(AUTH_EVENTS.SESSION_EXPIRED);
    }
    return Promise.reject(error);
  }
);

export default axiosInstance;