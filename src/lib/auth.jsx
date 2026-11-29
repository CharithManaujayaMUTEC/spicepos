import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { api, tokenStore, setUnauthorizedHandler, NetworkError } from './api.js'
import { db } from './db.js'
import { startSync, syncNow } from './sync.js'

const Ctx = createContext(null)
export const useAuth = () => useContext(Ctx)

const readUser = () => {
  try { return JSON.parse(localStorage.getItem('spicepos.user')) } catch { return null }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readUser)
  const [branchId, setBranch] = useState(localStorage.getItem('spicepos.branch'))
  const branches = useLiveQuery(async () => (await db.branches.toArray()).sort((a, b) => a.code.localeCompare(b.code)), [], [])

  const saveSession = useCallback((token, u) => {
    tokenStore.set(token)
    localStorage.setItem('spicepos.user', JSON.stringify(u))
    setUser(u)
  }, [])

  const logout = useCallback(() => {
    tokenStore.set(null)
    localStorage.removeItem('spicepos.user')
    setUser(null)
  }, [])

  useEffect(() => { setUnauthorizedHandler(logout) }, [logout])

  // Pick a branch: the user's own, else the last one used, else the first available.
  useEffect(() => {
    if (!user) return
    let next = user.branchId || branchId
    if (!next || (branches.length && !branches.some((b) => b.id === next))) next = branches[0]?.id || next
    if (next && next !== branchId) {
      localStorage.setItem('spicepos.branch', next)
      setBranch(next)
      syncNow()
    }
  }, [user, branches, branchId])

  // Start background sync and refresh permissions whenever we are signed in and online.
  useEffect(() => {
    if (!user) return
    startSync()
    api.get('auth/me').then(({ user: fresh }) => {
      localStorage.setItem('spicepos.user', JSON.stringify(fresh))
      setUser(fresh)
    }).catch((e) => { if (!(e instanceof NetworkError)) { /* 401 handled globally */ } })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id])

  const value = useMemo(() => ({
    user,
    branches,
    branch: branches.find((b) => b.id === branchId) || null,
    branchId,
    setBranchId: (id) => {
      localStorage.setItem('spicepos.branch', id)
      setBranch(id)
      syncNow()
    },
    can: (p) => !!user?.permissions?.includes(p),
    canAny: (...ps) => ps.some((p) => user?.permissions?.includes(p)),
    saveSession,
    logout,
  }), [user, branches, branchId, saveSession, logout])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
