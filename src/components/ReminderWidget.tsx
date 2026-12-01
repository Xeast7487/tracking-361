'use client'

import { useEffect, useState } from 'react'
import { getActiveEntryAction, getTodayHoursAction } from '@/app/actions'

type ReminderKey = 'punch-in' | 'lunch' | 'end-day' | 'short-hours'

type Reminder = {
  key: ReminderKey
  icon: string
  message: string
  sub?: string
  dot: string
}

function todayKey(key: ReminderKey) {
  const d = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })
  return `reminder-dismissed-${key}-${d}`
}

function isWeekday(date: Date) {
  const day = parseInt(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', weekday: 'short' }).format(date)
      .charAt(0).toUpperCase() + 'x'
  )
  // getDay() en Toronto
  const dow = new Date(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  ).getDay()
  return dow >= 1 && dow <= 5
}

function fmt(min: number) {
  const h = Math.floor(min / 60)
  const m = min % 60
  if (m === 0) return `${h}h`
  return `${h}h${String(m).padStart(2, '0')}`
}

export default function ReminderWidget() {
  const [reminder, setReminder] = useState<Reminder | null>(null)
  const [visible, setVisible]   = useState(false)
  const [leaving, setLeaving]   = useState(false)

  useEffect(() => {
    async function check() {
      const now = new Date()
      if (!isWeekday(now)) return

      const torontoStr = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Toronto', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
      }).format(now)
      const [h, m] = torontoStr.split(':').map(Number)
      const totalMin = h * 60 + m

      const entry = await getActiveEntryAction().catch(() => null)
      const hasActive = !!entry

      let r: Reminder | null = null

      // 8h00–9h30 : pas punchée
      if (!hasActive && totalMin >= 8 * 60 && totalMin < 9 * 60 + 30) {
        r = { key: 'punch-in', icon: '👋', message: "N'oublie pas de puncher !", dot: 'bg-emerald-400' }
      }
      // 11h45–13h15 : en train de travailler, heure du dîner
      else if (hasActive && totalMin >= 11 * 60 + 45 && totalMin < 13 * 60 + 15) {
        r = { key: 'lunch', icon: '🍽️', message: 'Pense à prendre ta pause dîner', dot: 'bg-amber-400' }
      }
      // 16h30–18h : en train de travailler
      else if (hasActive && totalMin >= 16 * 60 + 30 && totalMin < 18 * 60) {
        r = { key: 'end-day', icon: '🏁', message: "N'oublie pas de terminer ta journée", dot: 'bg-rose-400' }
      }
      // 15h00–17h30 : pas active + heures du jour < 6h
      else if (!hasActive && totalMin >= 15 * 60 && totalMin < 17 * 60 + 30) {
        const { totalMinutes } = await getTodayHoursAction().catch(() => ({ totalMinutes: 0, entryCount: 0 }))
        if (totalMinutes > 0 && totalMinutes < 360) {
          r = {
            key: 'short-hours',
            icon: '🤔',
            message: `Tu as seulement ${fmt(totalMinutes)} aujourd'hui`,
            sub: "C'est un oubli ou c'est correct ?",
            dot: 'bg-violet-400',
          }
        }
      }

      if (r && !localStorage.getItem(todayKey(r.key))) {
        setReminder(r)
        setVisible(true)
        setLeaving(false)
      }
    }

    check()
    const interval = setInterval(check, 5 * 60 * 1000)
    return () => clearInterval(interval)
  }, [])

  function dismiss() {
    if (!reminder) return
    localStorage.setItem(todayKey(reminder.key), '1')
    setLeaving(true)
    setTimeout(() => { setVisible(false); setLeaving(false) }, 300)
  }

  if (!visible) return null

  return (
    <div
      className={`fixed bottom-[88px] md:bottom-20 right-4 z-[90] flex items-start gap-2.5 pl-3 pr-2 py-2.5
        bg-slate-900/95 border border-slate-700/60 rounded-2xl shadow-2xl shadow-black/50 backdrop-blur-sm
        transition-all duration-300 ease-out max-w-[240px]
        ${leaving ? 'opacity-0 translate-y-2' : 'opacity-100 translate-y-0'}`}
    >
      <span className={`w-2 h-2 rounded-full flex-shrink-0 mt-1 ${reminder?.dot} animate-pulse`} />
      <div className="flex flex-col gap-0.5 min-w-0">
        <span className="text-xs text-slate-200 leading-snug font-medium">
          {reminder?.icon} {reminder?.message}
        </span>
        {reminder?.sub && (
          <span className="text-[11px] text-slate-400 leading-snug">{reminder.sub}</span>
        )}
      </div>
      <button
        onClick={dismiss}
        className="ml-0.5 flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-slate-500 hover:text-slate-300 hover:bg-slate-700/60 transition-colors text-xs"
        aria-label="Fermer"
      >
        ✕
      </button>
    </div>
  )
}
