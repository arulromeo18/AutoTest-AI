import React, { useEffect, useState } from 'react'
import { Cloud, LogOut, RefreshCw } from 'lucide-react'
export const hosted = document.documentElement.dataset.hosted === '1'
export function HostedBar() {
  const [sync, update] = useState(null)
  const [pending, wait] = useState(false)
  async function refresh(force) {
    if (force) wait(true)
    try {
      const response = await fetch('/api/owner-history', {
        method: force ? 'POST' : 'GET',
        cache: 'no-store',
      })
      if (response.status === 401) {
        location.reload()
        return
      }
      if (!response.ok) throw Error()
      update(await response.json())
    } catch {
      update({ error: 'Could not check history. Export your work.' })
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    if (!hosted) return
    let active = Date.now()
    const touch = () => {
      active = Date.now()
    }
    const resume = () => {
      touch()
      refresh(false)
    }
    const timer = setInterval(() => {
      if (!document.hidden && Date.now() - active < 90000) refresh(false)
    }, 25000)
    refresh(false)
    window.addEventListener('focus', resume)
    window.addEventListener('keydown', touch)
    window.addEventListener('pointerdown', touch)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', resume)
      window.removeEventListener('keydown', touch)
      window.removeEventListener('pointerdown', touch)
    }
  }, [])
  if (!hosted) return null
  const storage = !sync
    ? 'Checking storage…'
    : sync.error ||
      (!sync.enabled
        ? 'Temporary history · Export before sleep'
        : sync.pending
          ? 'Saving history…'
          : sync.last
            ? 'PostgreSQL · Saved ' + new Date(sync.last).toLocaleTimeString()
            : 'PostgreSQL connected')
  const button = {
    border: '1px solid #ffffff50',
    background: '#ffffff14',
    borderRadius: 8,
    color: '#fff',
    padding: '7px 11px',
    display: 'inline-flex',
    alignItems: 'center',
    cursor: 'pointer',
    gap: 7,
    minHeight: 32,
    fontSize: 12,
    fontWeight: 600,
  }
  return (
    <div
      style={{
        background: 'linear-gradient(112deg,#2247ba,#162742)',
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 12,
        padding: '14px 18px',
        borderRadius: 13,
        margin: '16px 0',
        color: '#fff',
        textAlign: 'left',
      }}
    >
      <Cloud size={23} />
      <div style={{ flex: '1 1 190px', minWidth: 0 }}>
        <div style={{ fontWeight: 650, fontSize: 14 }}>Private cloud · Owner access</div>
        <div
          role="status"
          style={{ color: sync?.error ? '#ffd7b8' : '#e4efff', lineHeight: 1.5, fontSize: 12 }}
        >
          {storage} · Chrome and Docker run on desktop
        </div>
      </div>
      {(sync?.enabled || sync?.error) && (
        <button type="button" disabled={pending} onClick={() => refresh(true)} style={button}>
          <RefreshCw size={14} /> Sync now
        </button>
      )}
      <form action="/logout" method="post" style={{ display: 'flex', margin: 0, padding: 0 }}>
        <button style={button}>
          <LogOut size={14} />
          Sign out
        </button>
      </form>
    </div>
  )
}
