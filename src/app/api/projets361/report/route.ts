import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { createSupabaseAdminClient } from '@/lib/supabase-admin'
import { torontoStartOfDay, torontoEndOfDay } from '@/lib/torontoDate'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

// Rapport d'heures pour projets361.ca (même plage et mêmes règles que /admin/reports).
// Lecture seule, protégé par PROJETS361_SECRET. Les taux horaires ne sont PAS exposés.
function same(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
const isDate = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s)
const isId = (s: string | null) => !s || /^[0-9a-fA-F-]{32,40}$/.test(s)

export async function GET(req: Request) {
  const secret = process.env.PROJETS361_SECRET
  const auth = req.headers.get('authorization') ?? ''
  if (!secret || !same(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 401 })
  }

  const q = new URL(req.url).searchParams
  const from = q.get('from'), to = q.get('to')
  if (!isDate(from) || !isDate(to)) return NextResponse.json({ error: 'Dates invalides' }, { status: 400 })
  const userId = q.get('user_id'), clientId = q.get('client_id'), projectId = q.get('project_id')
  if (![userId, clientId, projectId].every(isId)) return NextResponse.json({ error: 'Filtre invalide' }, { status: 400 })
  const billable = q.get('billable')

  const db = createSupabaseAdminClient()
  const rows: any[] = []
  for (let i = 0; ; i += 1000) {
    let query = db
      .from('time_entries')
      .select('id, user_id, client_id, project_id, started_at, ended_at, total_paused_ms, notes, is_billable, clients(name), projects(name), profiles(full_name)')
      .gte('started_at', torontoStartOfDay(from!))
      .lte('started_at', torontoEndOfDay(to!))
      .order('started_at', { ascending: false })
      .range(i, i + 999)
    if (userId) query = query.eq('user_id', userId)
    if (clientId) query = query.eq('client_id', clientId)
    if (projectId) query = query.eq('project_id', projectId)
    if (billable === 'true') query = query.eq('is_billable', true)
    if (billable === 'false') query = query.eq('is_billable', false)
    const { data, error } = await query
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rows.push(...(data ?? []))
    if (!data || data.length < 1000 || rows.length >= 10000) break
  }

  const entries = rows.map(r => {
    const end = r.ended_at ? new Date(r.ended_at).getTime() : null
    const hours = end === null ? null
      : Math.max(0, end - new Date(r.started_at).getTime() - (r.total_paused_ms ?? 0)) / 3_600_000
    return {
      id: r.id,
      user_id: r.user_id,
      user: (r.profiles as any)?.full_name ?? 'Inconnu',
      client_id: r.client_id,
      client: (r.clients as any)?.name ?? '',
      project_id: r.project_id,
      project: (r.projects as any)?.name ?? '',
      start: r.started_at,
      end: r.ended_at,
      hours: hours === null ? null : Math.round(hours * 10000) / 10000,
      billable: !!r.is_billable,
      notes: r.notes ?? '',
    }
  })

  // Listes pour les filtres
  const [pr, cl, pj] = await Promise.all([
    db.from('profiles').select('id, full_name').eq('is_active', true).order('full_name'),
    db.from('clients').select('id, name').order('name'),
    db.from('projects').select('id, name, client_id').order('name'),
  ])

  return NextResponse.json(
    {
      ok: true,
      from, to,
      entries,
      users: (pr.data ?? []).map((p: any) => ({ id: p.id, name: p.full_name })),
      clients: cl.data ?? [],
      projects: pj.data ?? [],
    },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } },
  )
}
