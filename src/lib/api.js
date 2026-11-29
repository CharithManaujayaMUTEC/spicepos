// Thin fetch wrapper. A NetworkError means "server unreachable" (=> go offline),
// an ApiError means the server answered with an error (=> show the message).
export class NetworkError extends Error {}
export class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

export const tokenStore = {
  get: () => localStorage.getItem('spicepos.token'),
  set: (t) => (t ? localStorage.setItem('spicepos.token', t) : localStorage.removeItem('spicepos.token')),
}

let onUnauthorized = () => {}
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn)

async function request(method, path, body, { timeout = 15000, auth = true } = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  let res
  try {
    const headers = { 'Content-Type': 'application/json' }
    const token = tokenStore.get()
    if (auth && token) headers.Authorization = `Bearer ${token}`
    res = await fetch(`/api/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
      cache: 'no-store',
    })
  } catch {
    throw new NetworkError('Cannot reach the server')
  } finally {
    clearTimeout(timer)
  }
  let data = null
  try { data = await res.json() } catch { /* non-JSON body */ }
  if (!res.ok) {
    // Gateway errors without our JSON body mean the backend is unreachable, not a business error.
    if (!data && [502, 503, 504].includes(res.status)) throw new NetworkError('Server unavailable')
    if (res.status === 401 && auth && path !== 'auth/login') onUnauthorized()
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status)
  }
  return data
}

export const api = {
  get: (p, o) => request('GET', p, undefined, o),
  post: (p, b, o) => request('POST', p, b ?? {}, o),
  put: (p, b, o) => request('PUT', p, b ?? {}, o),
  del: (p, o) => request('DELETE', p, undefined, o),
}
