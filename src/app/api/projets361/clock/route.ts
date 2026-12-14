import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { createSupabaseAdminClient } from '@/lib/supabase-admin'

export const dynamic = 'force-dynamic'
export const revalidate = 0
export const fetchCache = 'force-no-store'

// Démarre / arrête le chrono d'un employé depuis projets361.ca.
// Protégé par la clé secrète PROJETS361_SECRET. L'employé est identifié par son courriel.
function same(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
const norm = (s: string) =>
  (s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

export async function POST(req: Request) {
  const secret = process.env.PROJETS361_SECRET
  const auth = req.headers.get('authorization') ?? ''
  if (!secret || !same(auth, `Bearer ${secret}`)) return fail('Non autorisé', 401)

  let body: any
  try { body = await req.json() } catch { return fail('Requête invalide') }
  const action = String(body?.action ?? '')
  const email = String(body?.email ?? '').trim().toLowerCase()
  if (!email) return fail('Courriel manquant')

  const db = createSupabaseAdminClient()

  const { data: profs, error: pe } = await db.from('profiles').select('id, full_name, email, is_active')
  if (pe) return fail(pe.message, 500)
  const prof = (profs ?? []).find(p => (p.email ?? '').trim().toLowerCase() === email)
  if (!prof) return fail(`Aucun compte « ${email} » dans le suivi des heures. Le courriel doit être le même dans les deux systèmes.`, 404)
  if (prof.is_active === false) return fail('Ce compte est désactivé dans le suivi des heures.', 403)

  const now = new Date()

  // Termine la session ouverte de l'employé, s'il y en a une.
  async function closeOpen() {
    const { data: open } = await db.from('time_entries')
      .select('id, paused_at, total_paused_ms')
      .eq('user_id', prof!.id).is('ended_at', null)
    for (const e of open ?? []) {
      let paused = e.total_paused_ms ?? 0
      if (e.paused_at) paused += now.getTime() - new Date(e.paused_at).getTime()
      await db.from('time_entries')
        .update({ ended_at: now.toISOString(), paused_at: null, total_paused_ms: paused })
        .eq('id', e.id)
    }
    return (open ?? []).length
  }

  if (action === 'stop') {
    const n = await closeOpen()
    return NextResponse.json({ ok: true, stopped: n })
  }

  if (action === 'pause' || action === 'resume') {
    const { data: open } = await db.from('time_entries')
      .select('id, paused_at, total_paused_ms')
      .eq('user_id', prof.id).is('ended_at', null).limit(1)
    const e = (open ?? [])[0]
    if (!e) return fail('Aucune session en cours.', 409)
    if (action === 'pause') {
      if (e.paused_at) return NextResponse.json({ ok: true, paused: true })
      const { error } = await db.from('time_entries').update({ paused_at: now.toISOString() }).eq('id', e.id)
      if (error) return fail(error.message, 500)
      return NextResponse.json({ ok: true, paused: true })
    }
    if (!e.paused_at) return NextResponse.json({ ok: true, paused: false })
    const total = (e.total_paused_ms ?? 0) + (now.getTime() - new Date(e.paused_at).getTime())
    const { error } = await db.from('time_entries').update({ paused_at: null, total_paused_ms: total }).eq('id', e.id)
    if (error) return fail(error.message, 500)
    return NextResponse.json({ ok: true, paused: false })
  }

  if (action === 'start') {
    const pidIn = String(body?.project_id ?? '').trim()
    let client: { id: string; name: string } | undefined
    let project: { id: string; name: string } | undefined
    let createdClient = false, createdProject = false

    if (pidIn) {
      // Projet lié par son identifiant : on punche exactement dessus.
      const { data: pr } = await db.from('projects').select('id, name, client_id, clients(name)').eq('id', pidIn).maybeSingle()
      if (!pr) return fail('Projet introuvable dans le suivi des heures.', 404)
      const cn = Array.isArray((pr as any).clients) ? (pr as any).clients[0]?.name : (pr as any).clients?.name
      client = { id: (pr as any).client_id, name: cn ?? '' }
      project = { id: pr.id, name: pr.name }
    } else {
      const clientName = String(body?.client ?? '').trim()
      const projectName = String(body?.project ?? '').trim()
      if (!clientName || !projectName) return fail('Client et projet requis')

      // Client : trouvé sans tenir compte des accents/majuscules, sinon créé.
      const { data: clients, error: ce } = await db.from('clients').select('id, name')
      if (ce) return fail(ce.message, 500)
      client = (clients ?? []).find(c => norm(c.name) === norm(clientName))
      if (!client) {
        const { data, error } = await db.from('clients').insert({ name: clientName }).select('id, name').single()
        if (error || !data) return fail(error?.message ?? 'Création du client impossible', 500)
        client = data; createdClient = true
      }

      // Projet de ce client : trouvé ou créé.
      const { data: projects, error: pr } = await db.from('projects').select('id, name').eq('client_id', client.id)
      if (pr) return fail(pr.message, 500)
      project = (projects ?? []).find(p => norm(p.name) === norm(projectName))
      if (!project) {
        const { data, error } = await db.from('projects').insert({ client_id: client.id, name: projectName }).select('id, name').single()
        if (error || !data) return fail(error?.message ?? 'Création du projet impossible', 500)
        project = data; createdProject = true
      }
    }
    if (!client || !project) return fail('Projet introuvable', 404)

    const stopped = await closeOpen()
    const { error: ie } = await db.from('time_entries').insert({
      user_id: prof.id,
      client_id: client.id,
      project_id: project.id,
      is_billable: true,
      charge_web_dept: false,
      charge_client: false,
    })
    if (ie) return fail(ie.message, 500)
    return NextResponse.json({ ok: true, stopped, createdClient, createdProject, client: client.name, project: project.name })
  }

  return fail('Action inconnue')
}
