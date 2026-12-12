'use client'

import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useFormatter, useTranslations } from 'use-intl'

import { NumberBadge } from '@/components/numbers/number-badge'
import { buttonVariants } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useAuth } from '@/hooks/use-auth'
import { useNumberScope } from '@/hooks/use-number-scope'
import { apiFetch } from '@/lib/api-client'
import { Skeleton } from './skeleton'
import { useFormatDuration } from './use-format-duration'

export interface DashboardNumberRow {
  id: string
  label: string | null
  display_phone_number: string | null
  color: string | null
  open: number
  unread: number
  unassigned: number
  avg_first_reply_minutes: number | null
  sla_met_pct: number | null
  target_minutes: number
  open_now: boolean
}

export function NumbersBreakdownCard({ refreshKey = 0 }: { refreshKey?: number }) {
  const t = useTranslations('Dashboard.overview.numbersBreakdown')
  const format = useFormatter()
  const formatDuration = useFormatDuration()
  const { isWorkspaceAdmin } = useAuth()
  const { setScope } = useNumberScope()
  const [rows, setRows] = useState<DashboardNumberRow[] | null>(null)

  useEffect(() => {
    let cancelled = false
    apiFetch<{ numbers?: DashboardNumberRow[] }>('/api/dashboard/numbers', {
      cache: 'no-store',
    })
      .then((res) => {
        if (!cancelled) setRows(res.numbers ?? [])
      })
      .catch(() => {
        if (!cancelled) setRows([])
      })
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
        {isWorkspaceAdmin ? (
          <CardAction>
            <Link
              to="/settings"
              search={{ tab: 'whatsapp' }}
              className={buttonVariants({ variant: 'ghost', size: 'sm' })}
            >
              {t('link')}
            </Link>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="px-2">
        {rows === null ? (
          <div className="space-y-2 px-4 py-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {t('empty')}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">{t('colNumber')}</TableHead>
                <TableHead className="text-right">{t('colOpen')}</TableHead>
                <TableHead className="text-right">{t('colUnread')}</TableHead>
                <TableHead className="text-right">{t('colUnassigned')}</TableHead>
                <TableHead className="text-right">{t('colAvgReply')}</TableHead>
                <TableHead className="pr-4 text-right">{t('colSla')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={row.id}
                  onClick={() => setScope(row.id)}
                  className="cursor-pointer"
                >
                  <TableCell className="pl-4">
                    <div className="flex items-center gap-2">
                      <NumberBadge
                        number={{
                          id: row.id,
                          label: row.label,
                          display_phone_number: row.display_phone_number,
                          color: row.color,
                        }}
                      />
                      <span
                        className={
                          row.open_now
                            ? 'text-[11px] font-medium text-status-good'
                            : 'text-[11px] font-medium text-status-warning'
                        }
                      >
                        {row.open_now ? t('openStatus') : t('awayStatus')}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {format.number(row.open)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.unread > 0 ? (
                      <span className="font-medium text-foreground">
                        {format.number(row.unread)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">0</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.unassigned > 0 ? (
                      <span className="font-medium text-status-warning">
                        {format.number(row.unassigned)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">0</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {row.avg_first_reply_minutes !== null
                      ? formatDuration(row.avg_first_reply_minutes)
                      : '—'}
                  </TableCell>
                  <TableCell className="pr-4 text-right tabular-nums">
                    {row.sla_met_pct !== null
                      ? `${format.number(Math.round(row.sla_met_pct))}%`
                      : '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
