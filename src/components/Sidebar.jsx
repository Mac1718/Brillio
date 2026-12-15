import {
  BarChart3,
  Building2,
  ClipboardList,
  Cpu,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  History,
  LayoutDashboard,
  LogOut,
  Package,
  Settings,
  Table,
  Trash2,
  TrendingDown,
  TrendingUp,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react'

const NAV_GROUPS = [
  {
    label: 'Overview',
    items: [{ id: 'overview', label: 'Overview', icon: LayoutDashboard }],
  },
  {
    label: 'Financial Management',
    items: [
      { id: 'inventory', label: 'Budget', icon: Table },
      { id: 'analytics', label: 'Quarterly & Yearly Analytics', icon: BarChart3, long: true },
      { id: 'capex', label: 'CAPEX Management', icon: TrendingUp },
      { id: 'opex', label: 'OPEX Management', icon: TrendingDown },
      { id: 'costs', label: 'Cost & Purchases', icon: Wallet },
      { id: 'reports', label: 'Reports', icon: FileText },
    ],
  },
  {
    label: 'Vendor Management',
    items: [
      { id: 'vendors', label: 'Vendor Directory', icon: Building2 },
      { id: 'departments', label: 'Department Analytics', icon: Building2 },
    ],
  },
  {
    label: 'Asset Management',
    items: [
      { id: 'hardware', label: 'Hardware Components', icon: Cpu },
      { id: 'sam', label: 'SAM – Software Asset Management', icon: Package, long: true },
    ],
  },
  {
    label: 'Data Management',
    items: [
      { id: 'excel', label: 'Excel Center', icon: FileSpreadsheet },
      { id: 'assessments', label: 'Assessment Records', icon: ClipboardList },
      { id: 'recycle', label: 'Recycle Bin', icon: Trash2, admin: true },
      { id: 'audit', label: 'Audit Logs', icon: History, admin: true },
      { id: 'uploads', label: 'Uploaded Files', icon: FolderOpen, admin: true },
      { id: 'users', label: 'Users', icon: UserPlus, admin: true },
      { id: 'settings', label: 'Settings', icon: Settings },
    ],
  },
]

const ROLE_LABEL = { admin: 'Administrator', manager: 'Manager', user: 'Read-only user', engineer: 'Engineer' }

export default function Sidebar({
  page,
  onNavigate,
  assetCount,
  recordCount,
  isAdmin,
  isEngineer = false,
  user,
  onLogout,
  open,
  onClose,
}) {
  return (
    <>
      {open ? <div className="sidebar-scrim lg:hidden" onClick={onClose} /> : null}
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <div className="brand-lockup flex-1">
            <span className="brand-wordmark" aria-label="brillo">
              bri<span className="brand-ll">
                ll<span className="brand-dots" aria-hidden="true"><i /><i /></span>
              </span>
              o
            </span>
            <span className="brand-tagline">IT Assessment</span>
          </div>
          <button type="button" className="lg:hidden" onClick={onClose} aria-label="Close navigation" style={{ color: 'var(--sidebar-muted)' }}>
            <X size={17} />
          </button>
        </div>

        <nav className="nav-scroll">
          {(isEngineer ? NAV_GROUPS.filter((group) => group.items.some((item) => item.id === 'hardware')) : NAV_GROUPS).map((group) => {
            const items = group.items.filter((item) => (isEngineer ? item.id === 'hardware' : !item.admin || isAdmin))
            if (!items.length) return null
            return (
              <div key={group.label}>
                <div className="nav-group-label">{group.label}</div>
                {items.map((item) => {
                  const Icon = item.icon
                  const isActive = page === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`nav-item ${isActive ? 'active' : ''}`}
                      title={item.title || item.label}
                      onClick={() => {
                        onNavigate(item.id)
                        onClose()
                      }}
                    >
                      <Icon size={16} strokeWidth={1.8} className="flex-none" />
                      <span className={`flex-1 ${item.long ? 'nav-item-long' : 'truncate'}`}>{item.label}</span>
                      {item.id === 'assessments' && recordCount ? <span className="nav-badge">{recordCount}</span> : null}
                      {item.id === 'inventory' && assetCount ? <span className="nav-badge">{assetCount}</span> : null}
                      {isActive ? <span className="h-1.5 w-1.5 rounded-full" style={{ background: '#57d788' }} /> : null}
                    </button>
                  )
                })}
              </div>
            )
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-user">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] font-medium text-white" title={user?.name}>{user?.name}</div>
              <div className="truncate text-[10.5px]" style={{ color: 'var(--sidebar-muted)' }}>
                {ROLE_LABEL[user?.role] || 'User'} · {user?.email}
              </div>
            </div>
            <button type="button" className="sidebar-logout" onClick={onLogout} title="Sign out" aria-label="Sign out">
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </aside>
    </>
  )
}
