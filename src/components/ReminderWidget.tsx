'use client'

import { useEffect, useState } from 'react'
import { getActiveEntryAction } from '@/app/actions'

type ReminderKey = 'punch-in' | 'lunch' | 'end-day'

type Reminder = {
  key: ReminderKey
  icon: string
  message: string
  dot: string
}

function getReminder(hour: number, minute: number, hasActive: boolean): Reminder | null {
  const totalMin = hour * 60 + minute
  if (!hasActive && totalMin >= 8 * 60 && totalMin < 9 * 60 + 30)
    return { key: 'punch-in', icon: '👋', message: "N'oublie pas de puncher !", dot: 'bg-emerald-400' }
  if (hasActive && totalMin >= 11 * 60 + 45 && totalMin < 13 * 60 + 15)
    return { key: 'lunch', icon: '🍽️', message: 'Pense à prendre ta pause dîner', dot: 'bg-amber-400' }
  if (hasActive && totalMin >= 17 * 60 && totalMin < 18 * 60)
    return { key: 'end-day', icon: '🏁', message: "N'oublie pas de terminer ta journée", dot: 'bg-rose-400' }
  return null
}

function todayKey(key: ReminderKey) {
  const d = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })
  return `reminder-dismissed-${key}-${d}`
}

export default function ReminderWidget() {
  const [reminder, setReminder]   = useState<Reminder | null>(null)
  const [visible, setVisible]     = useState(false)
  const [leaving, setLeaving]     = useState(false)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined

    async function check() {
      const entry = await getActiveEntryAction().catch(() => null)
      const now = new Date()
      const torontoTime = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Toronto', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
      }).format(now)
      const [h, m] = torontoTime.split(':').map(Number)
      const r = getReminder(h, m, !!entry)
      if (r && !localStorage.getItem(todayKey(r.key))) {
        setReminder(r)
        setVisible(true)
        setLeaving(false)
      } else {
        dismiss()
      }
    }

    check()
    // re-check toutes les 5 minutes
    const interval = setInterval(check, 5 * 60 * 1000)
    return () => { clearInterval(interval); clearTimeout(timer) }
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
      className={`fixed bottom-[88px] md:bottom-6 right-4 z-[90] flex items-center gap-2.5 pl-3 pr-2 py-2
        bg-slate-900/95 border border-slate-700/60 rounded-2xl shadow-2xl shadow-black/50 backdrop-blur-sm
        transition-all duration-300 ease-out
        ${leaving ? 'opacity-0 translate-y-2' : 'opacity-100 translate-y-0'}`}
    >
      <span className={`w-2 h-2 rounded-full flex-shrink-0 ${reminder?.dot} animate-pulse`} />
      <span className="text-base leading-none select-none">{reminder?.icon}</span>
      <span className="text-xs text-slate-300 max-w-[180px] leading-tight">{reminder?.message}</span>
      <button
        onClick={dismiss}
        className="ml-1 flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-slate-500 hover:text-slate-300 hover:bg-slate-700/60 transition-colors text-xs"
        aria-label="Fermer"
      >
        ✕
      </button>
    </div>
  )
}
