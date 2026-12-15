import { Menu, Moon, Sun, UploadCloud } from 'lucide-react'

export default function Topbar({ title, dataset, theme, onToggleTheme, onMenu, onUpload, user, collapsed = false }) {
  return (
    <header className="topbar no-print">
      <button
        type="button"
        className="icon-btn nav-toggle"
        onClick={onMenu}
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-expanded={!collapsed}
        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      >
        <Menu size={17} />
      </button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-semibold tracking-[-0.012em]">{title}</div>
        <div className="hidden truncate text-[11.5px] faint sm:block">
          {dataset
            ? `${dataset.recordCount ?? dataset.rows.length} records · ${dataset.mapping.poDate != null ? 'PO dates stored' : 'no PO dates'}`
            : 'No assessment records yet'}
        </div>
      </div>

      {user ? (
        <div className="hidden items-center gap-2 sm:flex">
          <span className="badge">{user.role === 'admin' ? 'Admin' : user.role === 'manager' ? 'Manager' : user.role === 'engineer' ? 'Engineer' : 'User'}</span>
        </div>
      ) : null}

      <button type="button" className="icon-btn" onClick={onToggleTheme} aria-label="Toggle theme" title="Toggle light / dark">
        {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
      </button>
      {onUpload ? (
        <button type="button" className="btn btn-primary" onClick={onUpload}>
          <UploadCloud size={15} />
          <span className="hidden sm:inline">Upload Budget Excel</span>
        </button>
      ) : null}
    </header>
  )
}
