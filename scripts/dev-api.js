// Local stand-in for Vercel's serverless runtime: serves the same /api handler on :3001.
import http from 'node:http'
import handler from '../api/index.js'

const server = http.createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  try { req.body = raw ? JSON.parse(raw) : {} } catch { req.body = {} }
  res.status = (code) => ((res.statusCode = code), res)
  res.json = (data) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(data))
  }
  handler(req, res)
})
const PORT = Number(process.env.API_PORT) || 3001
server.listen(PORT, () => console.log(`API listening on http://localhost:${PORT}`))
