import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { createSupabaseAdminClient } from '@/lib/supabase-admin'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

// Lecture seule : sert les heures par client/projet au site projets361.ca.
// Protégé par une clé secrète (variable Vercel PROJETS361_SECRET).
function same(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export async function GET(req: Request) {
  const secret = process.env.PROJETS361_SECRET
  const auth = req.headers.get('authorization') ?? ''
  if (!secret || !same(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  }

  const db = createSupabaseAdminClient()
  const rows: any[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('time_entries')
      .select('id, started_at, ended_at, paused_at, total_paused_ms, clients(name), projects(name), profiles(full_name, email)')
      .order('started_at', { ascending: false })
      .range(from, from + 999)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rows.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }

  const now = Date.now()
  type Agg = { client: string; project: string; hours: number; users: Record<string, number> }
  const agg = new Map<string, Agg>()
  const active: any[] = []

  for (const r of rows) {
    const client = (r.clients as any)?.name ?? ''
    const project = (r.projects as any)?.name ?? ''
    const user = (r.profiles as any)?.full_name ?? 'Inconnu'
    const start = new Date(r.started_at).getTime()
    const end = r.ended_at ? new Date(r.ended_at).getTime() : now
    let paused = r.total_paused_ms ?? 0
    if (!r.ended_at && r.paused_at) paused += now - new Date(r.paused_at).getTime()
    const hours = Math.max(0, end - start - paused) / 3_600_000

    const key = `${client}|${project}`
    const a: Agg = agg.get(key) ?? { client, project, hours: 0, users: {} }
    a.hours += hours
    a.users[user] = (a.users[user] ?? 0) + hours
    agg.set(key, a)

    if (!r.ended_at) active.push({ user, email: ((r.profiles as any)?.email ?? '').toLowerCase(), client, project, since: r.started_at, paused: !!r.paused_at })
  }

  const round = (n: number) => Math.round(n * 100) / 100
  const projects = [...agg.values()].map(a => ({
    ...a,
    hours: round(a.hours),
    users: Object.fromEntries(Object.entries(a.users).map(([k, v]) => [k, round(v)])),
  }))

  return NextResponse.json(
    { ok: true, generatedAt: new Date().toISOString(), entries: rows.length, projects, active },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  )
}
