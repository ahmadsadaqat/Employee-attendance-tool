import { Clock, LogIn, LogOut } from 'lucide-react'
import type { CheckInRecord } from '../types'

export function LogAvatar({ log }: { log: CheckInRecord }) {
  return log.avatar ? (
    <img src={log.avatar} alt='' className='w-8 h-8 rounded-full object-cover' />
  ) : (
    <span aria-hidden='true' className='flex w-8 h-8 shrink-0 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-200'>
      {log.employeeName.slice(0, 2).toUpperCase()}
    </span>
  )
}

const badges = {
  CHECK_IN: {
    label: 'Check in', Icon: LogIn,
    color: 'bg-teal-50 dark:bg-teal-900/30 text-teal-700 dark:text-teal-400 border-teal-200 dark:border-teal-800',
  },
  CHECK_OUT: {
    label: 'Check out', Icon: LogOut,
    color: 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800',
  },
  UNCLASSIFIED: {
    label: 'Unclassified', Icon: Clock,
    color: 'bg-slate-50 dark:bg-slate-700/50 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-600',
  },
}

export function PunchBadge({ log }: { log: CheckInRecord }) {
  const { label, Icon, color } = badges[log.type]
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border whitespace-nowrap ${color}`}
      title={log.punchCode == null ? undefined : `Device punch code ${log.punchCode}`}
    >
      <Icon size={12} /> {label}
    </span>
  )
}
