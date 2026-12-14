import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { createSupabaseAdminClient } from '@/lib/supabase-admin'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

type Agg = { client_id: string; project_id: string; client: string; project: string; hours: number; users: Record<string, number>; byEmail: Record<string, number> }

function authorized(req: Request): boolean {
  const secret = process.env.PROJETS361_SECRET ?? ''
  const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!secret || !got) return false
  const a = Buffer.from(got), b = Buffer.from(secret)
  return a.length === b.length && timingSafeEqual(a, b)
}

const one = (x: any) => (Array.isArray(x) ? x[0] : x)
const norm = (s: string) =>
  (s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

export async function GET(req: Request) {
  const headers = { 'Cache-Control': 'no-store' }
  if (!authorized(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401, headers })

  const db = createSupabaseAdminClient()
  const rows: any[] = []
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await db
      .from('time_entries')
      .select('client_id, project_id, started_at, ended_at, paused_at, total_paused_ms, profiles(full_name, email), clients(name), projects(name)')
      .order('started_at', { ascending: true })
      .range(from, from + 999)
    if (error) return NextResponse.json({ error: error.message }, { status: 500, headers })
    rows.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }

  const agg: Record<string, Agg> = {}
  const active: any[] = []
  for (const r of rows) {
    const prof = one(r.profiles) ?? {}
    const client = one(r.clients)?.name ?? ''
    const project = one(r.projects)?.name ?? ''
    const user = prof.full_name ?? ''
    const email = String(prof.email ?? '').toLowerCase()
    if (!r.ended_at) {
      active.push({ user, email, client, project, client_id: r.client_id ?? '', project_id: r.project_id ?? '', since: r.started_at, paused: !!r.paused_at, paused_at: r.paused_at ?? null, paused_ms: r.total_paused_ms ?? 0 })
      continue
    }
    const ms = new Date(r.ended_at).getTime() - new Date(r.started_at).getTime() - (r.total_paused_ms ?? 0)
    const h = Math.max(0, ms) / 3600000
    const key = r.project_id ?? (client + '\u0001' + project)
    const a = (agg[key] ??= { client_id: r.client_id ?? '', project_id: r.project_id ?? '', client, project, hours: 0, users: {}, byEmail: {} })
    a.hours += h
    a.users[user] = (a.users[user] ?? 0) + h
    if (email) a.byEmail[email] = (a.byEmail[email] ?? 0) + h
  }

  const r2 = (n: number) => Math.round(n * 100) / 100
  const projects = Object.values(agg).map(a => ({
    client_id: a.client_id,
    project_id: a.project_id,
    client: a.client,
    project: a.project,
    hours: r2(a.hours),
    users: Object.fromEntries(Object.entries(a.users).map(([k, v]) => [k, r2(v)])),
    byEmail: Object.fromEntries(Object.entries(a.byEmail).map(([k, v]) => [k, r2(v)])),
  }))

  // Catalogue : tous les projets du suivi (même sans heures), pour les lier dans projets361.
  const [{ data: cl }, { data: pj }] = await Promise.all([
    db.from('clients').select('id, name'),
    db.from('projects').select('id, client_id, name'),
  ])
  const cname = new Map((cl ?? []).map((c: any) => [c.id, c.name]))
  const catalog = (pj ?? []).map((p: any) => ({ client_id: p.client_id, project_id: p.id, client: cname.get(p.client_id) ?? '', project: p.name }))

  return NextResponse.json({ ok: true, generatedAt: new Date().toISOString(), projects, active, catalog }, { headers })
}

// Synchronisation des projets depuis projets361.ca : trouve (ou crée) le client et le projet,
// ou renomme le projet déjà lié par son identifiant. Ne supprime jamais rien.
export async function POST(req: Request) {
  const headers = { 'Cache-Control': 'no-store' }
  if (!authorized(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401, headers })
  let body: any
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Requête invalide' }, { status: 400, headers }) }
  if (body?.action !== 'sync' || !Array.isArray(body.items)) return NextResponse.json({ error: 'Action inconnue' }, { status: 400, headers })

  const db = createSupabaseAdminClient()
  const [{ data: cl, error: e1 }, { data: pj, error: e2 }] = await Promise.all([
    db.from('clients').select('id, name'),
    db.from('projects').select('id, client_id, name'),
  ])
  if (e1 || e2) return NextResponse.json({ error: (e1 ?? e2)!.message }, { status: 500, headers })
  const clients: any[] = cl ?? [], projects: any[] = pj ?? []

  const out: any[] = []
  for (const it of body.items.slice(0, 60)) {
    const ref = String(it?.ref ?? '')
    const cn = String(it?.client ?? '').trim().slice(0, 200), pn = String(it?.project ?? '').trim().slice(0, 200)
    if (!cn || !pn) { out.push({ ref, error: 'Client et projet requis' }); continue }
    const pid = String(it?.pid ?? '')
    let proj = pid ? projects.find(p => p.id === pid) : undefined
    let client = clients.find(c => norm(c.name) === norm(cn))
    let created = false

    if (proj) {
      // Déjà lié : on suit le client et le nom de projets361.
      if (!client) {
        const { data, error } = await db.from('clients').insert({ name: cn }).select('id, name').single()
        if (error || !data) { out.push({ ref, error: error?.message ?? 'Client impossible' }); continue }
        client = data; clients.push(data)
      }
      if (proj.name !== pn || proj.client_id !== client.id) {
        const { error } = await db.from('projects').update({ name: pn, client_id: client.id }).eq('id', proj.id)
        if (error) { out.push({ ref, error: error.message }); continue }
        proj.name = pn; proj.client_id = client.id
      }
    } else {
      if (client) proj = projects.find(p => p.client_id === client.id && norm(p.name) === norm(pn))
      if (!proj && it?.create) {
        if (!client) {
          const { data, error } = await db.from('clients').insert({ name: cn }).select('id, name').single()
          if (error || !data) { out.push({ ref, error: error?.message ?? 'Client impossible' }); continue }
          client = data; clients.push(data)
        }
        const { data, error } = await db.from('projects').insert({ client_id: client.id, name: pn }).select('id, client_id, name').single()
        if (error || !data) { out.push({ ref, error: error?.message ?? 'Projet impossible' }); continue }
        proj = data; projects.push(data); created = true
      }
    }
    if (!proj) { out.push({ ref, found: false }); continue }
    out.push({ ref, found: true, created, client_id: proj.client_id, project_id: proj.id, client: clients.find(c => c.id === proj!.client_id)?.name ?? cn, project: proj.name })
  }
  return NextResponse.json({ ok: true, results: out }, { headers })
}
