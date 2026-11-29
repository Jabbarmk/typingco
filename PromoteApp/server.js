// PromoteApp — local helper for personal WhatsApp outreach to typing centers.
// No dependencies. Run: node server.js  ->  http://localhost:4500
// Binds to 127.0.0.1 only; data stays on this computer in ./data.
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DATA = path.join(HERE, 'data')
const PORT = Number(process.env.PORT) || 4500
const POSTER_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }
const MAX_POSTER = 8 * 1024 * 1024

await fs.mkdir(DATA, { recursive: true })

const readJson = async (file, fallback) => {
  try { return JSON.parse(await fs.readFile(path.join(DATA, file), 'utf8')) } catch { return fallback }
}
const writeJson = async (file, value) => {
  const tmp = path.join(DATA, file + '.tmp')
  await fs.writeFile(tmp, JSON.stringify(value, null, 1))
  await fs.rename(tmp, path.join(DATA, file))
}
const findPoster = async () => {
  for (const f of await fs.readdir(DATA)) {
    const ext = path.extname(f).toLowerCase()
    if (f.toLowerCase().startsWith('poster') && POSTER_TYPES[ext]) return { file: path.join(DATA, f), type: POSTER_TYPES[ext] }
  }
  return null
}
const body = (req, limit) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0
  req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy() } else chunks.push(c) })
  req.on('end', () => resolve(Buffer.concat(chunks)))
  req.on('error', reject)
})
const send = (res, code, data, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(type === 'application/json' ? JSON.stringify(data) : data)
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    if (req.method === 'GET' && url.pathname === '/') {
      return send(res, 200, await fs.readFile(path.join(HERE, 'index.html')), 'text/html; charset=utf-8')
    }
    if (req.method === 'GET' && url.pathname === '/api/leads') return send(res, 200, await readJson('leads.json', []))
    if (req.method === 'GET' && url.pathname === '/api/state') {
      return send(res, 200, await readJson('state.json', { settings: {}, leads: {} }))
    }
    if (req.method === 'PUT' && url.pathname === '/api/state') {
      const state = JSON.parse((await body(req, 2 * 1024 * 1024)).toString('utf8'))
      if (!state || typeof state !== 'object' || typeof state.leads !== 'object') return send(res, 400, { error: 'bad state' })
      await writeJson('state.json', state)
      return send(res, 200, { ok: true })
    }
    if (req.method === 'GET' && url.pathname === '/api/poster') {
      const p = await findPoster()
      if (!p) return send(res, 404, { error: 'no poster yet' })
      return send(res, 200, await fs.readFile(p.file), p.type)
    }
    if (req.method === 'PUT' && url.pathname === '/api/poster') {
      const ext = Object.keys(POSTER_TYPES).find(e => POSTER_TYPES[e] === req.headers['content-type'])
      if (!ext) return send(res, 415, { error: 'use PNG, JPG or WEBP' })
      const buf = await body(req, MAX_POSTER)
      const old = await findPoster()
      if (old) await fs.unlink(old.file)
      await fs.writeFile(path.join(DATA, 'poster' + ext), buf)
      return send(res, 200, { ok: true })
    }
    send(res, 404, { error: 'not found' })
  } catch (e) {
    send(res, 500, { error: e.message })
  }
}).listen(PORT, '127.0.0.1', () => console.log(`PromoteApp running on http://localhost:${PORT}`))
