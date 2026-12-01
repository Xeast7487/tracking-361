import { createSupabaseServerClient } from '@/lib/supabase-server'
import { getViewingUserId } from '@/lib/getViewingUser'
import Anthropic from '@anthropic-ai/sdk'
import { NextRequest } from 'next/server'

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

function fmtMs(ms: number) {
  const totalMin = Math.round(ms / 60000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h === 0) return `${m}min`
  return m === 0 ? `${h}h` : `${h}h${m.toString().padStart(2, '0')}`
}

function torontoDate(date = new Date()) {
  return date.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })
}

export async function POST(req: NextRequest) {
  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return new Response('Non authentifié', { status: 401 })

  const { viewingId } = await getViewingUserId(user.id)
  const { messages } = await req.json() as { messages: { role: 'user' | 'assistant'; content: string }[] }
  if (!messages?.length) return new Response('Messages manquants', { status: 400 })

  const today = torontoDate()
  const weekStart = (() => {
    const d = new Date()
    const dow = new Date(
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
    ).getDay()
    const diff = dow === 0 ? 6 : dow - 1
    const mon = new Date(d)
    mon.setDate(d.getDate() - diff)
    return torontoDate(mon)
  })()

  const [profileRes, activeRes, weekRes] = await Promise.all([
    supabase.from('profiles').select('full_name').eq('id', viewingId).single(),
    supabase
      .from('time_entries')
      .select('started_at, paused_at, total_paused_ms, clients(name), projects(name)')
      .eq('user_id', viewingId)
      .is('ended_at', null)
      .maybeSingle(),
    supabase
      .from('time_entries')
      .select('started_at, ended_at, total_paused_ms, clients(name), projects(name)')
      .eq('user_id', viewingId)
      .gte('started_at', `${weekStart}T00:00:00`)
      .not('ended_at', 'is', null)
      .order('started_at', { ascending: false }),
  ])

  const name = profileRes.data?.full_name ?? 'l\'employé'
  const firstName = name.split(' ')[0]
  const active = activeRes.data

  // Résumé de la semaine par jour
  const byDay: Record<string, { totalMs: number; entries: string[] }> = {}
  for (const e of weekRes.data ?? []) {
    const day = (e.started_at as string).slice(0, 10)
    const ms = Math.max(0,
      new Date(e.ended_at!).getTime() - new Date(e.started_at).getTime() - (e.total_paused_ms ?? 0)
    )
    const client = (e.clients as any)?.name
    const project = (e.projects as any)?.name
    const label = [client, project].filter(Boolean).join(' / ') || 'Général'
    if (!byDay[day]) byDay[day] = { totalMs: 0, entries: [] }
    byDay[day].totalMs += ms
    byDay[day].entries.push(`${fmtMs(ms)} → ${label}`)
  }

  const weekSummary = Object.entries(byDay)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, d]) => {
      const lines = d.entries.map(l => `    · ${l}`).join('\n')
      return `  ${day} (total: ${fmtMs(d.totalMs)})\n${lines}`
    }).join('\n')

  const activeStatus = active
    ? (() => {
        const now = Date.now()
        const paused = !!active.paused_at
        const elapsedMs = paused
          ? new Date(active.paused_at!).getTime() - new Date(active.started_at).getTime() - (active.total_paused_ms ?? 0)
          : now - new Date(active.started_at).getTime() - (active.total_paused_ms ?? 0)
        const client = (active.clients as any)?.name
        const project = (active.projects as any)?.name
        const label = [client, project].filter(Boolean).join(' / ') || 'Général'
        return `EN COURS${paused ? ' (en pause)' : ''} depuis ${fmtMs(elapsedMs)} → ${label}`
      })()
    : 'Pas punchée présentement'

  const system = `Tu es un assistant de pointage pour ${firstName}. Tu parles en français, de façon amicale et concise.

Tu réponds UNIQUEMENT aux questions sur :
- Les heures travaillées (aujourd'hui, cette semaine, un jour précis)
- Le statut de punch actuel (punchée ou non, en pause)
- Les rappels de punch / pause / fin de journée

Si on te pose n'importe quelle autre question, réponds gentiment : "Je suis là seulement pour t'aider avec tes heures et ton pointage 😊"

DONNÉES EN TEMPS RÉEL de ${name} — ${today}

STATUT ACTUEL
${activeStatus}

HEURES CETTE SEMAINE (depuis le ${weekStart})
${weekSummary || 'Aucune entrée cette semaine.'}`

  const stream = anthropic.messages.stream({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 512,
    system,
    messages,
  })

  const readable = new ReadableStream({
    async start(controller) {
      for await (const chunk of stream) {
        if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
          controller.enqueue(new TextEncoder().encode(chunk.delta.text))
        }
      }
      controller.close()
    },
  })

  return new Response(readable, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}
