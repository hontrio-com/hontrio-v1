'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Copy, Download, KeyRound, ShieldCheck, Smartphone } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { Card } from '@/components/app/surface'
import { Button, linkStyles } from '@/components/app/button'
import { Checkbox, Input } from '@/components/app/input'
import { Callout, Skeleton } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { cn } from '@/lib/utils'

// =============================================
// Verificarea în doi pași a administratorului: prima dată, codul QR pentru
// aplicația de autentificare și cele 10 coduri de rezervă; apoi, la fiecare
// 12 ore, codul de 6 cifre din aplicație (sau un cod de rezervă). Fără ea,
// panoul de administrare nu se deschide (proxy.ts).
// =============================================

type Status = { enabled: boolean; email: string | null; recovery_left: number }
type Step = 'intro' | 'scan' | 'codes' | 'verify'

/** Unde se întoarce omul: doar o pagină a panoului (aceeași regulă ca pe server). */
function nextPage(): string {
  const next = new URLSearchParams(window.location.search).get('next')
  return next && /^\/admin(\/[A-Za-z0-9/_?=&%.-]*)?$/.test(next) && !next.startsWith('/admin/mfa') ? next : '/admin/stats'
}

async function post(body: Record<string, unknown>) {
  const res = await fetch('/api/admin/mfa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: res.ok, data: await res.json().catch(() => ({})) as Record<string, unknown> }
}

export default function AdminMfaPage() {
  const { t } = useT()
  const [status, setStatus] = useState<Status | null>(null)
  const [step, setStep] = useState<Step>('intro')
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null)
  const [codes, setCodes] = useState<string[]>([])
  const [saved, setSaved] = useState(false)
  const [code, setCode] = useState('')
  const [recovery, setRecovery] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/admin/mfa').then(r => (r.ok ? r.json() : null)).then((d: Status | null) => {
      setStatus(d)
      if (d?.enabled) setStep('verify')
    }).catch(() => setStatus(null))
  }, [])

  const go = () => { window.location.assign(nextPage()) }

  async function begin() {
    setBusy(true); setError('')
    const r = await post({ action: 'setup' })
    setBusy(false)
    if (!r.ok) { setError(String(r.data.error || t('admin.mfa_error'))); return }
    setSetup({ secret: String(r.data.secret), qr: String(r.data.qr) })
    setStep('scan')
  }

  async function submit(action: 'enable' | 'verify') {
    setBusy(true); setError('')
    const r = await post({ action, code })
    setBusy(false)
    if (!r.ok) { setError(String(r.data.error || t('admin.mfa_error'))); return }
    if (action === 'enable') {
      setCodes(Array.isArray(r.data.recovery_codes) ? (r.data.recovery_codes as string[]) : [])
      setStep('codes')
      return
    }
    if (typeof r.data.recovery_left === 'number') toast.warning(t('admin.mfa_recovery_left', { count: r.data.recovery_left }))
    go()
  }

  function download() {
    const blob = new Blob([`Hontrio · ${status?.email ?? ''}\n\n${codes.join('\n')}\n`], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'hontrio-coduri-rezerva.txt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  const codeInput = (onEnter: () => void) => (
    <Input value={code} onChange={e => { setCode(e.target.value); setError('') }} autoFocus
      onKeyDown={e => { if (e.key === 'Enter' && code.trim()) onEnter() }}
      inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code" maxLength={recovery ? 12 : 7}
      placeholder={recovery ? 'abcd-efgh' : '123456'} aria-label={t(recovery ? 'admin.mfa_recovery_label' : 'admin.mfa_code_label')}
      className={cn('h-12 text-center font-mono text-[20px] tracking-[0.3em]', recovery && 'tracking-[0.15em]')} />
  )

  return (
    <FadeIn className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center py-10">
      <Card className="p-7">
        <span className="grid size-11 place-items-center rounded-2xl bg-neutral-900 text-white"><ShieldCheck className="size-5" /></span>
        <h1 className="mt-5 text-[22px] font-semibold tracking-[-0.02em] text-neutral-950">
          {t(step === 'verify' ? 'admin.mfa_verify_title' : step === 'codes' ? 'admin.mfa_codes_title' : 'admin.mfa_setup_title')}
        </h1>

        {!status && <div className="mt-5 space-y-3"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-11 rounded-full" /></div>}

        {status && step === 'intro' && (
          <div className="mt-2 space-y-5">
            <p className="text-[13.5px] leading-relaxed text-neutral-500">{t('admin.mfa_setup_desc')}</p>
            <ul className="space-y-2 text-[13px] text-neutral-600">
              <li className="flex gap-2"><Smartphone className="mt-0.5 size-4 shrink-0 text-neutral-400" />{t('admin.mfa_setup_app')}</li>
              <li className="flex gap-2"><KeyRound className="mt-0.5 size-4 shrink-0 text-neutral-400" />{t('admin.mfa_setup_codes')}</li>
            </ul>
            {error && <Callout tone="danger">{error}</Callout>}
            <Button variant="primary" className="w-full" loading={busy} onClick={begin}>{t('admin.mfa_setup_start')}</Button>
          </div>
        )}

        {step === 'scan' && setup && (
          <div className="mt-2 space-y-4">
            <p className="text-[13.5px] leading-relaxed text-neutral-500">{t('admin.mfa_scan_desc')}</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={setup.qr} alt={t('admin.mfa_qr_alt')} width={220} height={220} className="mx-auto rounded-xl ring-1 ring-neutral-200" />
            <div className="rounded-xl bg-neutral-50 px-3 py-2.5 ring-1 ring-inset ring-neutral-200/70">
              <p className="text-[11.5px] text-neutral-500">{t('admin.mfa_manual_key')}</p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <code className="break-all font-mono text-[12.5px] text-neutral-900">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
                <Button size="icon" variant="ghost" aria-label={t('admin.copy')} onClick={() => { navigator.clipboard.writeText(setup.secret).then(() => toast.success(t('admin.copied'))) }}><Copy /></Button>
              </div>
            </div>
            <label className="block text-[13px] font-medium text-neutral-700">{t('admin.mfa_code_label')}</label>
            {codeInput(() => submit('enable'))}
            {error && <Callout tone="danger">{error}</Callout>}
            <Button variant="primary" className="w-full" loading={busy} disabled={!code.trim()} onClick={() => submit('enable')}>{t('admin.mfa_enable')}</Button>
          </div>
        )}

        {step === 'codes' && (
          <div className="mt-2 space-y-4">
            <p className="text-[13.5px] leading-relaxed text-neutral-500">{t('admin.mfa_codes_desc')}</p>
            <div className="grid grid-cols-2 gap-2 rounded-xl bg-neutral-50 p-3 font-mono text-[13.5px] text-neutral-900 ring-1 ring-inset ring-neutral-200/70">
              {codes.map(c => <span key={c} className="text-center">{c}</span>)}
            </div>
            <div className="flex gap-2">
              <Button className="flex-1" onClick={download}><Download />{t('admin.mfa_codes_download')}</Button>
              <Button className="flex-1" onClick={() => { navigator.clipboard.writeText(codes.join('\n')).then(() => toast.success(t('admin.copied'))) }}><Copy />{t('admin.copy')}</Button>
            </div>
            <Checkbox checked={saved} onChange={setSaved}>{t('admin.mfa_codes_saved')}</Checkbox>
            <Button variant="primary" className="w-full" disabled={!saved} onClick={go}>{t('admin.mfa_continue')}</Button>
          </div>
        )}

        {step === 'verify' && (
          <div className="mt-2 space-y-4">
            <p className="text-[13.5px] leading-relaxed text-neutral-500">{t(recovery ? 'admin.mfa_recovery_desc' : 'admin.mfa_verify_desc')}</p>
            {codeInput(() => submit('verify'))}
            {error && <Callout tone="danger">{error}</Callout>}
            <Button variant="primary" className="w-full" loading={busy} disabled={!code.trim()} onClick={() => submit('verify')}>{t('admin.mfa_verify')}</Button>
            <button type="button" onClick={() => { setRecovery(r => !r); setCode(''); setError('') }} className={cn(linkStyles, 'mx-auto block text-[12.5px] font-normal text-neutral-500')}>
              {t(recovery ? 'admin.mfa_use_app' : 'admin.mfa_use_recovery')}
            </button>
          </div>
        )}
      </Card>
    </FadeIn>
  )
}
