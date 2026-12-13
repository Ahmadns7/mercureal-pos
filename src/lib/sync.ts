import { loadInventory, loadSales, loadStockDeltas, saveInventory, saveSales, saveStockDeltas } from './store'
import { loadDebts, saveDebts } from './debts'
import { loadExpenses, saveExpenses } from './expenses'

export type SyncSnapshot = {
  inventory: unknown
  sales: unknown
  stock: unknown
  debts: unknown
  expenses: unknown
  saved_at: string
}

export const SUPABASE_URL = 'https://fapupzahogvondmwscoq.supabase.co'
export const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZhcHVwemFob2d2b25kbXdzY29xIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI4ODA5NTQsImV4cCI6MjEwODQ1Njk1NH0.usIm2CPqy3gqqEUIa6B8loU2GOHWOSZl-bFvWEjYJS0'

const SETTINGS_KEY = 'mr-pos-sync'
export type SyncSettings = { shopId: string; pin: string }
export function loadSyncSettings(): SyncSettings | null {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    const p = raw ? JSON.parse(raw) : null
    return p?.shopId && p?.pin ? p : null
  } catch {
    return null
  }
}
export function saveSyncSettings(s: SyncSettings | null) {
  if (s) localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  else localStorage.removeItem(SETTINGS_KEY)
}

function localSnapshot(): Omit<SyncSnapshot, 'saved_at'> {
  return {
    inventory: loadInventory(),
    sales: loadSales(),
    stock: loadStockDeltas(),
    debts: loadDebts(),
    expenses: loadExpenses(),
  }
}

function applySnapshot(s: SyncSnapshot) {
  if (Array.isArray(s.inventory)) saveInventory(s.inventory)
  if (Array.isArray(s.sales)) saveSales(s.sales)
  if (typeof s.stock === 'object' && s.stock !== null) saveStockDeltas(s.stock as Record<string, number>)
  if (Array.isArray(s.debts)) saveDebts(s.debts)
  if (Array.isArray(s.expenses)) saveExpenses(s.expenses)
}

// Cloud sync goes through two database functions (pos_sync_push /
// pos_sync_pull) that verify the shop PIN against a bcrypt hash inside
// Postgres. The table itself is not accessible with the anon key, so the
// PIN check cannot be bypassed from the client. See supabase-setup.sql.
async function rpc(fn: string, args: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  })
  if (!res.ok) {
    const detail = await res.text()
    if (detail.includes('invalid shop id or pin')) {
      throw new Error('no backup found for that shop id and pin')
    }
    throw new Error(`supabase ${res.status}: ${detail}`)
  }
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

export async function pushSnapshot(shopId: string, pin: string): Promise<void> {
  await rpc('pos_sync_push', { p_shop_id: shopId, p_pin: pin, p_data: localSnapshot() })
}

export async function pullSnapshot(shopId: string, pin: string): Promise<SyncSnapshot> {
  const rows = await rpc('pos_sync_pull', { p_shop_id: shopId, p_pin: pin })
  if (!rows || !rows[0]) throw new Error('no backup found for that shop id and pin')
  applySnapshot(rows[0].data)
  return rows[0].data
}
