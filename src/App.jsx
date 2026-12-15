import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import Sidebar from './components/Sidebar'
import { ConfirmProvider } from './components/ConfirmDialog'
import RecycleBin from './pages/RecycleBin'
import Topbar from './components/Topbar'
import AssetDrawer from './components/AssetDrawer'
import Overview from './pages/Overview'
import InventoryPage from './pages/InventoryPage'
import Costs from './pages/Costs'
import Reports from './pages/Reports'
import Settings from './pages/Settings'
import Login from './pages/Login'
import Assessments from './pages/Assessments'
import Analytics from './pages/Analytics'
import Vendors from './pages/Vendors'
import Sam from './pages/Sam'
import Hardware from './pages/Hardware'
import Users from './pages/Users'
import { DEFAULT_SETTINGS } from './lib/format'
import { usePersistentState, useTheme } from './lib/storage'
import { datasetFromRecords, recordToAsset } from './lib/records'
import { buildMaintenance, buildTickets } from './lib/normalize'
import { api } from './lib/api'
import { useAuth } from './auth/AuthContext'
import Departments from './pages/Departments'
import CostType from './pages/CostType'
import ExcelCenter from './pages/ExcelCenter'
import AuditLogs from './pages/AuditLogs'
import Uploads from './pages/Uploads'

const TITLES = {
  overview: 'Overview',
  capex: 'CAPEX Management',
  opex: 'OPEX Management',
  excel: 'Excel Center',
  audit: 'Audit Logs',
  uploads: 'Uploaded Files',
  assessments: 'Assessment Records',
  analytics: 'Quarterly & Yearly Analytics',
  inventory: 'Budget',
  departments: 'Department Analytics',
  costs: 'Cost & Purchase Analytics',
  reports: 'Reports',
  vendors: 'Vendors',
  sam: 'SAM – Software Asset Management',
  hardware: 'Hardware Components',
  users: 'Users',
  recycle: 'Recycle Bin',
  settings: 'Settings',
}

const PAGE_SIZE = 200

export default function App() {
  const { user, loading, isAdmin, isEngineer, logout } = useAuth()
  const [records, setRecords] = useState([])
  const [extras, setExtras] = useState({ tickets: null, maintenance: null, meta: null })
  const [dataState, setDataState] = useState({ loading: false, error: '' })
  const [storedSettings, setSettings] = usePersistentState('itam.settings.v2', DEFAULT_SETTINGS)
  const [theme, setTheme] = usePersistentState('itam.theme.v1', 'light')
  const [page, setPage] = useState('overview')
  const [menuOpen, setMenuOpen] = useState(false)
  // Desktop collapse is a separate state from the mobile drawer: on a large
  // screen the hamburger shrinks the rail and the page reclaims the width.
  const [sidebarCollapsed, setSidebarCollapsed] = usePersistentState('itam.sidebar.v1', false)
  const [selected, setSelected] = useState(null)
  const [toast, setToast] = useState(null)
  const [refreshToken, setRefreshToken] = useState(0)
  const toastTimer = useRef(null)

  const settings = useMemo(() => ({ ...DEFAULT_SETTINGS, ...storedSettings }), [storedSettings])
  useTheme(theme, setTheme)

  const notify = useCallback((message) => {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 3200)
  }, [])

  const loadData = useCallback(async () => {
    if (!user || user.role === 'engineer') {
      setRecords([])
      setExtras({ tickets: null, maintenance: null, meta: null })
      setDataState({ loading: false, error: '' })
      return
    }
    setDataState({ loading: true, error: '' })
    try {
      const items = []
      let pageNumber = 1
      let total = Infinity
      while (items.length < total && pageNumber <= 50) {
        const data = await api.get(`/assessments?page=${pageNumber}&pageSize=${PAGE_SIZE}`)
        total = data.total
        items.push(...data.items)
        if (!data.items.length) break
        pageNumber += 1
      }
      const [supporting] = await Promise.all([api.get('/dataset').catch(() => ({ meta: null, tickets: null, maintenance: null }))])
      setRecords(items)
      setExtras(supporting)
      setDataState({ loading: false, error: '' })
    } catch (error) {
      setDataState({ loading: false, error: error.message })
    }
  }, [user])

  useEffect(() => {
    loadData()
  }, [loadData, refreshToken])

  useEffect(() => {
    if (isEngineer) {
      setPage('hardware')
      setSelected(null)
    }
  }, [isEngineer])

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [page])

  useEffect(() => () => clearTimeout(toastTimer.current), [])

  // Keep the internal page state in sync with the browser URL so direct
  // links, bookmarks and the address bar always show the right module.
  useEffect(() => {
    const match = window.location.pathname.match(/^\/(\w+)(?:\/|$)/)
    if (match) {
      const target = match[1]
      if (target === 'upload') setPage('excel')
      else if (target === 'records') setPage('assessments')
      else if (['overview', 'capex', 'opex', 'excel', 'audit', 'uploads', 'assessments', 'analytics', 'vendors', 'sam', 'hardware', 'users', 'recycle', 'settings', 'inventory', 'departments', 'costs', 'reports'].includes(target)) setPage(target)
    }
  }, [])

  // Leaving an admin-only page (for example after a role change) clears it.
  useEffect(() => {
    if (!isAdmin && ['users', 'recycle', 'audit', 'uploads'].includes(page)) setPage('overview')
  }, [isAdmin, page])

  const assets = useMemo(() => records.map((record, index) => recordToAsset(record, index)), [records])
  const dataset = useMemo(
    () => (records.length ? datasetFromRecords(records, extras.meta || {}, extras) : null),
    [records, extras],
  )

  const tickets = useMemo(() => (extras.tickets?.rows ? buildTickets(extras.tickets, settings) : []), [extras.tickets, settings])
  const maintenanceRecords = useMemo(
    () => (extras.maintenance?.rows ? buildMaintenance(extras.maintenance, settings) : []),
    [extras.maintenance, settings],
  )

  // Legacy page ids map onto the consolidated modules so old links and
  // bookmarks keep working after the Excel Upload and Financial Records
  // pages were merged into Excel Center and Assessment Records.
  const navigate = (next) => {
    if (isEngineer) {
      setPage('hardware')
      setMenuOpen(false)
      return
    }
    const target = next === 'upload' ? 'excel' : next === 'records' ? 'assessments' : next
    setPage(target)
    setMenuOpen(false)
  }

  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark')
  const refresh = () => setRefreshToken((value) => value + 1)

  if (loading) {
    return (
      <div className="app-splash">
        <span className="brand-wordmark" aria-label="brillo">
          bri<span className="brand-ll">
            ll<span className="brand-dots" aria-hidden="true"><i /><i /></span>
          </span>
          o
        </span>
        <p>Loading…</p>
      </div>
    )
  }

  if (!user) return <Login />

  const pageProps = {
    assets,
    dataset,
    settings,
    tickets,
    maintenanceRecords,
    navigate,
    onSelect: setSelected,
    notify,
    onRemoveDataset: null,
    refreshKey: refreshToken,
    onChanged: refresh,
  }

  const hasData = records.length > 0

  const renderPage = () => {
    if (isEngineer) return <Hardware notify={notify} refreshKey={refreshToken} onChanged={refresh} />
    if (page === 'overview') return <Overview {...pageProps} />
    if (page === 'capex' || page === 'opex') {
      return (
        <CostType
          type={page === 'capex' ? 'CAPEX' : 'OPEX'}
          notify={notify}
          settings={settings}
          refreshKey={refreshToken}
          onChanged={refresh}
          navigate={navigate}
        />
      )
    }
    if (page === 'excel') {
      return <ExcelCenter notify={notify} settings={settings} onChanged={refresh} navigate={navigate} />
    }
    if (page === 'audit' && isAdmin) return <AuditLogs />
    if (page === 'uploads' && isAdmin) return <Uploads />
    if (page === 'assessments') return <Assessments notify={notify} settings={settings} refreshKey={refreshToken} onChanged={refresh} navigate={navigate} />
    if (page === 'analytics') return <Analytics refreshKey={refreshToken} settings={settings} />
    if (page === 'vendors') return <Vendors notify={notify} />
    if (page === 'sam') return <Sam notify={notify} refreshKey={refreshToken} />
    if (page === 'hardware') return <Hardware notify={notify} refreshKey={refreshToken} onChanged={refresh} />
    if (page === 'users' && isAdmin) return <Users notify={notify} />
    if (page === 'recycle' && isAdmin) return <RecycleBin notify={notify} refreshKey={refreshToken} onChanged={refresh} />
    if (page === 'settings') {
      return (
        <Settings theme={theme} setTheme={setTheme} notify={notify} onCleared={refresh} />
      )
    }
    // Budget has its own empty state, so it stays reachable on a fresh or
    // cleared installation instead of being replaced by a generic notice.
    if (page === 'inventory') {
      return (
        <InventoryPage
          {...pageProps}
          dataset={
            dataset || {
              fileName: 'No import yet',
              sheetName: 'Budget',
              headers: [],
              mapping: {},
              importedAt: new Date().toISOString(),
              rows: [],
            }
          }
        />
      )
    }
    if (!hasData) {
      return (
        <div className="card p-6">
          <h2 className="text-[17px] font-semibold tracking-[-0.014em]">No assessment records available</h2>
          <p className="mt-1 max-w-xl text-[12.5px] muted">
            {isAdmin
              ? 'Upload an Excel file to get started. Every dashboard, chart and report is calculated only from records you import or enter.'
              : 'An administrator needs to upload an Excel file before this module has data.'}
          </p>
          {isAdmin ? (
            <div className="mt-4 flex gap-2">
              <button type="button" className="btn btn-primary" onClick={() => navigate('excel')}>Upload Excel</button>
              <button type="button" className="btn" onClick={() => navigate('assessments')}>Add manually</button>
            </div>
          ) : null}
        </div>
      )
    }
    if (page === 'departments') return <Departments {...pageProps} />
    if (page === 'costs') return <Costs {...pageProps} />
    if (page === 'reports') return <Reports {...pageProps} />
    return <Overview {...pageProps} />
  }

  return (
    <ConfirmProvider>
    <div className={`app-shell ${sidebarCollapsed ? 'collapsed' : ''}`}>
      <Sidebar
        page={page}
        onNavigate={navigate}
        assetCount={assets.length}
        recordCount={records.length}
        isAdmin={isAdmin}
        isEngineer={isEngineer}
        user={user}
        onLogout={logout}
        open={menuOpen}
        collapsed={sidebarCollapsed}
        onClose={() => setMenuOpen(false)}
      />

      <div className="main">
        <Topbar
          title={isEngineer ? 'Hardware Components' : TITLES[page] || 'Overview'}
          dataset={dataset}
          theme={theme === 'dark' ? 'dark' : 'light'}
          onToggleTheme={toggleTheme}
          collapsed={sidebarCollapsed}
          onMenu={() => {
            const desktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches
            if (desktop) setSidebarCollapsed(!sidebarCollapsed)
            else setMenuOpen(true)
          }}
          onUpload={isAdmin && page !== 'sam' ? () => navigate('excel') : null}
          user={user}
        />

        <main className="page-body">
          {dataState.error ? (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-3 py-2.5 text-[12px]" style={{ background: 'var(--red-soft)', color: 'var(--red)' }}>
              <span>Could not load assessment data: {dataState.error}</span>
              <button type="button" className="btn btn-sm" onClick={refresh}>Retry</button>
            </div>
          ) : null}
          {renderPage()}
        </main>
      </div>

      {selected ? <AssetDrawer asset={selected} settings={settings} onClose={() => setSelected(null)} showMissingValues={page === 'inventory'} /> : null}
      {toast ? (
        <div className="toast" role="status" aria-live="polite">
          <CheckCircle2 size={15} strokeWidth={2.1} />
          <span>{toast}</span>
        </div>
      ) : null}
    </div>
    </ConfirmProvider>
  )
}
