import jwt from 'jsonwebtoken'
import { query } from './db.js'
import { ALL_PERMISSIONS } from '../../shared/permissions.js'

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const secret = () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set')
  return process.env.JWT_SECRET
}

// Long-lived so cashiers stay signed in through a whole offline shift.
export const signToken = (uid) => jwt.sign({ uid }, secret(), { expiresIn: '30d' })

export async function loadUser(userId) {
  const { rows } = await query(
    `SELECT u.id, u.username, u.full_name, u.active, u.branch_id, u.role_id,
            r.name AS role_name, r.is_system, r.permissions
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
    [userId],
  )
  const u = rows[0]
  if (!u) return null
  return publicUser(u)
}

export const parsePerms = (p) => (typeof p === 'string' ? JSON.parse(p) : p || [])

export function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    fullName: u.full_name,
    active: !!u.active,
    branchId: u.branch_id,
    roleId: u.role_id,
    roleName: u.role_name,
    // The system administrator role always holds the full catalog.
    permissions: u.is_system ? ALL_PERMISSIONS : parsePerms(u.permissions),
  }
}

export async function authenticate(req) {
  const h = req.headers.authorization || ''
  const token = h.startsWith('Bearer ') ? h.slice(7) : null
  if (!token) throw new HttpError(401, 'Not signed in')
  let payload
  try {
    payload = jwt.verify(token, secret())
  } catch {
    throw new HttpError(401, 'Session expired')
  }
  const user = await loadUser(payload.uid)
  if (!user || !user.active) throw new HttpError(401, 'Account disabled')
  return user
}

export const can = (user, perm) => user.permissions.includes(perm)

export function requirePerm(user, ...perms) {
  if (!perms.some((p) => can(user, p))) throw new HttpError(403, 'You do not have permission to do that')
}

// Branch-restricted users may only touch their own branch.
export function requireBranchAccess(user, branchId) {
  if (user.branchId && user.branchId !== branchId) throw new HttpError(403, 'Not allowed for this branch')
}
