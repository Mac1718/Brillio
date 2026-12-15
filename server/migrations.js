import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import * as XLSX from 'xlsx'
import { exec, one, query } from './db.js'
import { config } from './config.js'
import { detectSheetStructure } from '../src/lib/excel.js'
import { normalizeVendorName } from './lib/vendors.js'
import { dedupeKeyFor } from './lib/validate.js'
import { dedupeKeyForSoftware } from './lib/software.js'
import { looksLikeHardwareWorkbook } from './lib/hardwareExcel.js'
import { migrateLegacySpendFy } from './lib/fySpend.js'

const migrations = [
  {
    id: '001_init',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users (email);

      CREATE TABLE IF NOT EXISTS vendors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        state TEXT NOT NULL,
        address TEXT,
        contact_person TEXT,
        email TEXT,
        phone TEXT,
        category TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        created_by TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS vendors_name_city_unique ON vendors (name, city);
      CREATE INDEX IF NOT EXISTS vendors_city ON vendors (city);

      CREATE TABLE IF NOT EXISTS imports (
        id TEXT PRIMARY KEY,
        file_name TEXT NOT NULL,
        file_size INTEGER NOT NULL DEFAULT 0,
        stored_path TEXT,
        sheet_name TEXT,
        assessment_date_column TEXT,
        row_count INTEGER NOT NULL DEFAULT 0,
        imported_count INTEGER NOT NULL DEFAULT 0,
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        invalid_count INTEGER NOT NULL DEFAULT 0,
        warnings TEXT,
        imported_by TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS import_sheets (
        id TEXT PRIMARY KEY,
        import_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        sheet_name TEXT,
        payload TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assessments (
        id TEXT PRIMARY KEY,
        asset_id TEXT,
        serial TEXT,
        name TEXT,
        category TEXT,
        brand TEXT,
        model TEXT,
        quantity INTEGER,
        employee TEXT,
        department TEXT,
        location TEXT,
        asset_status TEXT,
        purchase_date TEXT,
        price REAL,
        current_value REAL,
        warranty_start TEXT,
        warranty_end TEXT,
        storage TEXT,
        storage_type TEXT,
        ram TEXT,
        processor TEXT,
        os TEXT,
        vendor_id TEXT,
        vendor_name TEXT,
        assessment_date TEXT NOT NULL,
        assessment_year INTEGER NOT NULL,
        assessment_quarter TEXT NOT NULL,
        assessment_status TEXT NOT NULL,
        notes TEXT,
        source TEXT NOT NULL,
        import_id TEXT,
        raw_row TEXT,
        dedupe_key TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS assessments_dedupe_unique ON assessments (dedupe_key);
      CREATE INDEX IF NOT EXISTS assessments_year_quarter ON assessments (assessment_year, assessment_quarter);
      CREATE INDEX IF NOT EXISTS assessments_status ON assessments (assessment_status);
      CREATE INDEX IF NOT EXISTS assessments_vendor ON assessments (vendor_id);
      CREATE INDEX IF NOT EXISTS assessments_date ON assessments (assessment_date);
    `,
  },
  {
    id: '002_assessment_standard_fields',
    sql: `
      ALTER TABLE assessments ADD COLUMN cost_type TEXT;
      ALTER TABLE assessments ADD COLUMN project_id TEXT;
      ALTER TABLE assessments ADD COLUMN project_name TEXT;
      ALTER TABLE assessments ADD COLUMN memo TEXT;
      ALTER TABLE assessments ADD COLUMN bau TEXT;
      ALTER TABLE assessments ADD COLUMN remarks TEXT;
      ALTER TABLE assessments ADD COLUMN cost_q1 REAL;
      ALTER TABLE assessments ADD COLUMN cost_q2 REAL;
      ALTER TABLE assessments ADD COLUMN cost_q3 REAL;
      ALTER TABLE assessments ADD COLUMN cost_q4 REAL;
      ALTER TABLE assessments ADD COLUMN total_budget_fy REAL;
      ALTER TABLE assessments ADD COLUMN spend_fy REAL;
      ALTER TABLE assessments ADD COLUMN savings REAL;
      ALTER TABLE assessments ADD COLUMN excess REAL;
      ALTER TABLE assessments ADD COLUMN po TEXT;
      ALTER TABLE assessments ADD COLUMN po_date TEXT;
      ALTER TABLE assessments ADD COLUMN pr TEXT;
      ALTER TABLE assessments ADD COLUMN pr_date TEXT;
      CREATE INDEX IF NOT EXISTS assessments_project ON assessments (project_id);
      CREATE INDEX IF NOT EXISTS assessments_department ON assessments (department);
    `,
  },
  {
    id: '003_software_assets',
    sql: `
      CREATE TABLE IF NOT EXISTS software_assets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        purchased_date TEXT,
        expiry_date TEXT NOT NULL,
        vendor_id TEXT,
        vendor_name TEXT,
        licence_type TEXT,
        licence_quantity INTEGER,
        software_status TEXT,
        remarks TEXT,
        dedupe_key TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS software_assets_dedupe_unique ON software_assets (dedupe_key);
      CREATE INDEX IF NOT EXISTS software_assets_expiry ON software_assets (expiry_date);
      CREATE INDEX IF NOT EXISTS software_assets_vendor ON software_assets (vendor_id);
    `,
  },
  {
    id: '004_sam_import_metadata',
    sql: `
      ALTER TABLE software_assets ADD COLUMN source TEXT;
      ALTER TABLE software_assets ADD COLUMN raw_row TEXT;
    `,
  },
  {
    // Vendor identity is a normalised name so "NetConnect Solutions",
    // "NETCONNECT SOLUTIONS" and "  NetConnect   Solutions " resolve to one
    // master record. Existing duplicates are folded into the oldest record
    // and their assessments are re-pointed before the unique index is added.
    id: '006_vendor_master_sync',
    async run() {
      const addColumn = async (statement) => {
        try {
          await exec(statement)
        } catch (error) {
          if (!/duplicate column|already exists/i.test(String(error.message))) throw error
        }
      }
      await addColumn('ALTER TABLE vendors ADD COLUMN name_normalized TEXT')
      await addColumn('ALTER TABLE imports ADD COLUMN vendors_matched INTEGER NOT NULL DEFAULT 0')
      await addColumn('ALTER TABLE imports ADD COLUMN vendors_created INTEGER NOT NULL DEFAULT 0')

      const rows = await query('SELECT id, name, created_at FROM vendors ORDER BY created_at ASC, id ASC')
      const keepByNormalized = new Map()
      for (const row of rows) {
        const key = normalizeVendorName(row.name)
        if (!key) continue
        if (keepByNormalized.has(key)) {
          const keeperId = keepByNormalized.get(key)
          await query('UPDATE assessments SET vendor_id = ? WHERE vendor_id = ?', [keeperId, row.id])
          await query('DELETE FROM vendors WHERE id = ?', [row.id])
        } else {
          keepByNormalized.set(key, row.id)
          await query('UPDATE vendors SET name_normalized = ? WHERE id = ?', [key, row.id])
        }
      }
      await exec('CREATE UNIQUE INDEX IF NOT EXISTS vendors_name_normalized_unique ON vendors (name_normalized)')
    },
  },
  {
    // PO Date became the single source of truth for the reporting year and
    // quarter. Reclassify stored records from their stored PO Date; records
    // with no PO Date keep their previous classification and are flagged in
    // the app rather than being given an invented quarter.
    id: '005_po_date_classification',
    sql: `
      UPDATE assessments
      SET assessment_year = CAST(substr(po_date, 1, 4) AS INTEGER),
          assessment_quarter = 'Q' || CAST((CAST(substr(po_date, 6, 2) AS INTEGER) + 2) / 3 AS INTEGER)
      WHERE po_date IS NOT NULL
        AND length(po_date) >= 10
        AND substr(po_date, 5, 1) = '-';
    `,
  },
  {
    // Assessments imported before vendor master sync store only the vendor name
    // text. Link them to a master vendor record (creating a location-less one)
    // so vendor-wise reporting reads the relationship for every record.
    id: '007_backfill_assessment_vendors',
    async run() {
      const rows = await query(
        'SELECT id, vendor_name FROM assessments WHERE vendor_id IS NULL AND vendor_name IS NOT NULL',
      )
      const now = new Date().toISOString()
      const vendorIdByKey = new Map()
      for (const row of rows) {
        const displayName = String(row.vendor_name || '').trim()
        const key = normalizeVendorName(displayName)
        if (!key) continue
        if (!vendorIdByKey.has(key)) {
          const existing = await query('SELECT id FROM vendors WHERE name_normalized = ?', [key])
          let vendorId = existing[0]?.id
          if (!vendorId) {
            vendorId = crypto.randomUUID()
            await query(
              `INSERT INTO vendors (id, name, name_normalized, city, state, created_at, updated_at)
               VALUES (?, ?, ?, '', '', ?, ?)
               ON CONFLICT (name_normalized) DO NOTHING`,
              [vendorId, displayName, key, now, now],
            )
            vendorId = (await query('SELECT id FROM vendors WHERE name_normalized = ?', [key]))[0].id
          }
          vendorIdByKey.set(key, vendorId)
        }
        await query('UPDATE assessments SET vendor_id = ? WHERE id = ?', [vendorIdByKey.get(key), row.id])
      }
    },
  },
  {
    // The register has no Assessment Date column, so it is dropped with its
    // index. Duplicate identity is now the asset/project plus its PO Date, so
    // stored keys are recomputed before the column goes away.
    id: '008_remove_assessment_date',
    async run() {
      const rows = await query('SELECT id, asset_id, serial, project_id, memo, po_date, dedupe_key FROM assessments')
      const seen = new Set()
      for (const row of rows) {
        if (!row.asset_id && !row.serial && !row.project_id && !row.memo) continue
        const key = dedupeKeyFor({
          assetId: row.asset_id,
          serial: row.serial,
          projectId: row.project_id,
          memo: row.memo,
          poDate: row.po_date,
        })
        // A collision keeps the row's existing key so the unique index holds.
        if (seen.has(key)) continue
        seen.add(key)
        if (key !== row.dedupe_key) await query('UPDATE assessments SET dedupe_key = ? WHERE id = ?', [key, row.id])
      }
      await exec('DROP INDEX IF EXISTS assessments_date')
      await exec('ALTER TABLE assessments DROP COLUMN assessment_date')
      try {
        await exec('ALTER TABLE imports DROP COLUMN assessment_date_column')
      } catch (error) {
        if (!/no such column/i.test(String(error.message))) throw error
      }
    },
  },
  {
    // Resolved city coordinates are cached so every vendor city in the master
    // list can be placed on the map without repeated geocoding, and new cities
    // resolve automatically when they are first used.
    id: '009_city_locations',
    sql: `
      CREATE TABLE IF NOT EXISTS city_locations (
        id TEXT PRIMARY KEY,
        city_key TEXT NOT NULL,
        state_key TEXT NOT NULL,
        city TEXT NOT NULL,
        state TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        source TEXT NOT NULL,
        resolved_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS city_locations_unique ON city_locations (city_key, state_key);
      CREATE INDEX IF NOT EXISTS city_locations_city ON city_locations (city_key);
    `,
  },
  {
    // Vendors are no longer India-only: each record can carry a country, and
    // resolved locations cache the country/country code used by the world map.
    id: '010_vendor_country',
    run: async () => {
      const addColumn = async (table, column, type) => {
        try {
          await exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
        } catch (error) {
          if (!/duplicate column|already exists/i.test(String(error.message))) throw error
        }
      }
      await addColumn('vendors', 'country', 'TEXT')
      await addColumn('city_locations', 'country', 'TEXT')
      await addColumn('city_locations', 'country_code', 'TEXT')
      await exec('CREATE INDEX IF NOT EXISTS vendors_country ON vendors (country)')
    },
  },
  {
    // Every deletion keeps a complete snapshot of the removed row so it can be
    // restored with its original id and relationships for 72 hours.
    id: '011_recycle_bin',
    sql: `
      CREATE TABLE IF NOT EXISTS recycle_bin (
        id TEXT PRIMARY KEY,
        module TEXT NOT NULL,
        record_id TEXT NOT NULL,
        label TEXT NOT NULL,
        subtitle TEXT,
        payload TEXT NOT NULL,
        context TEXT,
        deleted_by TEXT,
        deleted_by_name TEXT,
        deleted_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS recycle_bin_expires ON recycle_bin (expires_at);
      CREATE INDEX IF NOT EXISTS recycle_bin_module ON recycle_bin (module, deleted_at);
      CREATE INDEX IF NOT EXISTS recycle_bin_record ON recycle_bin (module, record_id);
    `,
  },
  {
    // Custom columns are metadata plus typed values, never physical columns, so
    // a user-defined field can never reach the SQL parser or a migration. The
    // audit log records every field-level change with who made it and when.
    id: '012_custom_fields_audit',
    sql: `
      CREATE TABLE IF NOT EXISTS custom_columns (
        id TEXT PRIMARY KEY,
        module TEXT NOT NULL DEFAULT 'assessments',
        key TEXT NOT NULL,
        label TEXT NOT NULL,
        type TEXT NOT NULL,
        required INTEGER NOT NULL DEFAULT 0,
        options TEXT,
        default_value TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS custom_columns_key_unique ON custom_columns (module, key);
      CREATE INDEX IF NOT EXISTS custom_columns_module ON custom_columns (module, position);

      CREATE TABLE IF NOT EXISTS custom_values (
        id TEXT PRIMARY KEY,
        column_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        value TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS custom_values_unique ON custom_values (column_id, record_id);
      CREATE INDEX IF NOT EXISTS custom_values_record ON custom_values (record_id);

      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY,
        module TEXT NOT NULL,
        record_id TEXT,
        action TEXT NOT NULL,
        label TEXT,
        user_id TEXT,
        user_name TEXT,
        changes TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS audit_log_created ON audit_log (created_at);
      CREATE INDEX IF NOT EXISTS audit_log_record ON audit_log (module, record_id);
      CREATE INDEX IF NOT EXISTS audit_log_action ON audit_log (action);
    `,
  },
  {
    // Year-wise quarterly periods.
    //
    // Q1–Q4 are no longer four fields that overwrite one another: a value is
    // stored once per (record, financial year, quarter, actual/forecast), so
    // FY'26 and FY'27 quarters coexist. FY forecasts use the same table with
    // kind='fy'. The historical cost_q1..q4 columns are left untouched; the
    // existing values are copied into the new table as the record-year actual
    // quarters, so no financial data is lost or reinterpreted.
    id: '013_year_wise_periods',
    async run() {
      const addColumn = async (statement) => {
        try {
          await exec(statement)
        } catch (error) {
          if (!/duplicate column|already exists/i.test(String(error.message))) throw error
        }
      }
      await exec(`
        CREATE TABLE IF NOT EXISTS assessment_periods (
          id TEXT PRIMARY KEY,
          record_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          year INTEGER NOT NULL,
          quarter TEXT NOT NULL DEFAULT '',
          value_type TEXT NOT NULL,
          amount REAL,
          source TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS assessment_periods_unique
          ON assessment_periods (record_id, kind, year, quarter, value_type);
        CREATE INDEX IF NOT EXISTS assessment_periods_period
          ON assessment_periods (kind, year, quarter, value_type);
      `)
      await addColumn('ALTER TABLE assessments ADD COLUMN employee_gl TEXT')

      const rows = await query(
        `SELECT id, assessment_year, cost_q1, cost_q2, cost_q3, cost_q4 FROM assessments
         WHERE cost_q1 IS NOT NULL OR cost_q2 IS NOT NULL OR cost_q3 IS NOT NULL OR cost_q4 IS NOT NULL`,
      )
      const now = new Date().toISOString()
      for (const row of rows) {
        const year = Number(row.assessment_year)
        if (!Number.isInteger(year) || year < 1900 || year > 2999) continue
        for (const [index, quarter] of ['Q1', 'Q2', 'Q3', 'Q4'].entries()) {
          const amount = row[`cost_q${index + 1}`]
          if (amount == null || Number.isNaN(Number(amount))) continue
          await query(
            `INSERT INTO assessment_periods (id, record_id, kind, year, quarter, value_type, amount, source, created_at, updated_at)
             VALUES (?, ?, 'quarter', ?, ?, 'actual', ?, 'migration', ?, ?)
             ON CONFLICT (record_id, kind, year, quarter, value_type) DO NOTHING`,
            [crypto.randomUUID(), row.id, year, quarter, Number(amount), now, now],
          )
        }
      }
    },
  },
  {
    // The original worksheet is part of the record.
    //
    // Each assessment keeps the exact header row it was imported under
    // (source_headers) next to its raw cells (raw_row), so Asset Inventory can
    // show every sheet column with its own name and order — including columns
    // outside the standard schema. Historic imports are backfilled from the
    // workbook still stored in the uploads folder; if a file is gone those rows
    // fall back to the standard column list rather than losing data.
    id: '014_source_headers',
    async run() {
      const addColumn = async (table, column, type) => {
        try {
          await exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
        } catch (error) {
          if (!/duplicate column|already exists/i.test(String(error.message))) throw error
        }
      }
      await addColumn('assessments', 'source_headers', 'TEXT')
      await addColumn('imports', 'headers', 'TEXT')

      const imports = await query('SELECT id, stored_path, sheet_name FROM imports')
      for (const row of imports) {
        if (!row.stored_path) continue
        try {
          const file = path.join(config.uploadDir, row.stored_path)
          if (!fs.existsSync(file)) continue
          const workbook = XLSX.read(fs.readFileSync(file), { type: 'buffer', cellDates: true })
          const sheetName =
            row.sheet_name && workbook.SheetNames.includes(row.sheet_name) ? row.sheet_name : workbook.SheetNames[0]
          if (!sheetName) continue
          const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: '', blankrows: false })
          const structure = detectSheetStructure(matrix)
          if (!structure?.headers?.length) continue
          const headers = JSON.stringify(structure.headers)
          await query('UPDATE imports SET headers = ? WHERE id = ? AND headers IS NULL', [headers, row.id])
          await query('UPDATE assessments SET source_headers = ? WHERE import_id = ? AND source_headers IS NULL', [
            headers,
            row.id,
          ])
        } catch {
          // A missing or unreadable historic file is not fatal: those records
          // simply show the standard columns instead of their sheet columns.
        }
      }
    },
  },
  {
    // SAM fields are optional, so the software name, expire date and dedupe key
    // can no longer be NOT NULL. SQLite cannot drop a constraint in place, so
    // the table is rebuilt once; stored values are copied unchanged and dedupe
    // keys are recomputed with the current rule so a re-uploaded file still
    // matches the rows it created.
    id: '015_software_optional_fields',
    async run() {
      await exec(`
        CREATE TABLE software_assets_rebuild (
          id TEXT PRIMARY KEY,
          name TEXT,
          purchased_date TEXT,
          expiry_date TEXT,
          vendor_id TEXT,
          vendor_name TEXT,
          licence_type TEXT,
          licence_quantity INTEGER,
          software_status TEXT,
          remarks TEXT,
          dedupe_key TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          source TEXT,
          raw_row TEXT
        )
      `)
      await exec(`
        INSERT INTO software_assets_rebuild (
          id, name, purchased_date, expiry_date, vendor_id, vendor_name, licence_type,
          licence_quantity, software_status, remarks, dedupe_key, created_by, created_at,
          updated_at, source, raw_row)
        SELECT id, name, purchased_date, expiry_date, vendor_id, vendor_name, licence_type,
          licence_quantity, software_status, remarks, dedupe_key, created_by, created_at,
          updated_at, source, raw_row
        FROM software_assets
      `)
      await exec('DROP TABLE software_assets')
      await exec('ALTER TABLE software_assets_rebuild RENAME TO software_assets')

      const rows = await query('SELECT * FROM software_assets')
      for (const row of rows) {
        const key = dedupeKeyForSoftware({
          name: row.name,
          vendorName: row.vendor_name,
          softwareStatus: row.software_status,
          purchasedDate: row.purchased_date,
          expiryDate: row.expiry_date,
        })
        if (key !== row.dedupe_key) {
          await query('UPDATE software_assets SET dedupe_key = ? WHERE id = ?', [key, row.id])
        }
      }

      await exec('CREATE UNIQUE INDEX IF NOT EXISTS software_assets_dedupe_unique ON software_assets (dedupe_key)')
      await exec('CREATE INDEX IF NOT EXISTS software_assets_expiry ON software_assets (expiry_date)')
      await exec('CREATE INDEX IF NOT EXISTS software_assets_vendor ON software_assets (vendor_id)')
    },
  },
  {
    // A PO number is not an identity: one PO legitimately carries several cost
    // lines. Duplicate detection now hashes the whole business entry, so stored
    // keys are recomputed once. Rows themselves are never changed, and a row
    // whose recomputed key would collide keeps its previous key so the unique
    // index and the data stay intact.
    id: '016_budget_composite_dedupe',
    async run() {
      const rows = await query('SELECT * FROM assessments')
      const seen = new Set()
      for (const row of rows) {
        if (!row.asset_id && !row.serial && !row.project_id && !row.memo) continue
        const key = dedupeKeyFor({
          assetId: row.asset_id,
          serial: row.serial,
          name: row.name,
          category: row.category,
          brand: row.brand,
          model: row.model,
          quantity: row.quantity,
          employee: row.employee,
          department: row.department,
          location: row.location,
          purchaseDate: row.purchase_date,
          price: row.price,
          currentValue: row.current_value,
          warrantyStart: row.warranty_start,
          warrantyEnd: row.warranty_end,
          storage: row.storage,
          storageType: row.storage_type,
          ram: row.ram,
          processor: row.processor,
          os: row.os,
          vendorName: row.vendor_name,
          costType: row.cost_type,
          projectId: row.project_id,
          projectName: row.project_name,
          memo: row.memo,
          bau: row.bau,
          remarks: row.remarks,
          employeeGl: row.employee_gl,
          costQ1: row.cost_q1,
          costQ2: row.cost_q2,
          costQ3: row.cost_q3,
          costQ4: row.cost_q4,
          totalBudgetFy: row.total_budget_fy,
          spendFy: row.spend_fy,
          savings: row.savings,
          excess: row.excess,
          po: row.po,
          poDate: row.po_date,
          pr: row.pr,
          prDate: row.pr_date,
        })
        if (seen.has(key)) continue
        seen.add(key)
        if (key !== row.dedupe_key) {
          await query('UPDATE assessments SET dedupe_key = ? WHERE id = ?', [key, row.id])
        }
      }
    },
  },
  {
    // File metadata lives in the database; the bytes live in the configured
    // storage backend (local disk in development, Azure Blob in production).
    // Import workbooks stored before this migration are registered here so they
    // stay visible and downloadable through the same API.
    id: '017_stored_files',
    async run() {
      await exec(`
        CREATE TABLE IF NOT EXISTS stored_files (
          id TEXT PRIMARY KEY,
          module TEXT NOT NULL,
          record_id TEXT,
          kind TEXT NOT NULL DEFAULT 'upload',
          original_name TEXT NOT NULL,
          storage_key TEXT NOT NULL,
          provider TEXT NOT NULL,
          content_type TEXT,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          checksum TEXT,
          created_by TEXT,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS stored_files_key_unique ON stored_files (storage_key);
        CREATE INDEX IF NOT EXISTS stored_files_module_record ON stored_files (module, record_id);
        CREATE INDEX IF NOT EXISTS stored_files_created ON stored_files (created_at)
      `)

      const legacy = await query(
        "SELECT id, file_name, file_size, stored_path, imported_by, created_at FROM imports WHERE stored_path IS NOT NULL AND stored_path <> ''",
      )
      for (const row of legacy) {
        const existing = await one('SELECT id FROM stored_files WHERE storage_key = ?', [row.stored_path])
        if (existing) continue
        await query(
          `INSERT INTO stored_files
             (id, module, record_id, kind, original_name, storage_key, provider, content_type, size_bytes, checksum, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            'assessments',
            row.id,
            'import',
            row.file_name || 'import.xlsx',
            row.stored_path,
            'local',
            /\\.(xls)$/i.test(row.file_name || '')
              ? 'application/vnd.ms-excel'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            Number(row.file_size || 0),
            null,
            row.imported_by || null,
            row.created_at || new Date().toISOString(),
          ],
        )
      }
    },
  },
  {
    // Description is a Budget column in its own right: it was previously folded
    // into Memo, so it gets a stored column of its own. Existing rows keep
    // their Memo values untouched and Description starts empty.
    id: '017_budget_description_column',
    async run() {
      const addColumn = async (table, column, type) => {
        try {
          await exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
        } catch (error) {
          if (!/duplicate column|already exists/i.test(String(error.message))) throw error
        }
      }
      await addColumn('assessments', 'description', 'TEXT')
    },
  },
  {
    // Budget and SAM columns, including existing custom columns, are optional.
    id: '018_budget_sam_optional_columns',
    sql: "UPDATE custom_columns SET required = 0 WHERE module IN ('assessments', 'software') AND required <> 0;",
  },
  {
    // These headings came from Hardware spreadsheets that were incorrectly
    // converted into SAM custom columns by older SAM imports. Deactivate only
    // their SAM metadata: keep custom values and software records intact.
    id: '019_sam_hardware_column_isolation',
    sql: `
      UPDATE custom_columns
      SET is_active = 0, updated_at = CURRENT_TIMESTAMP
      WHERE module = 'software'
        AND LOWER(TRIM(label)) IN (
          'asset id', 'serial number', 'quantity', 'asset name', 'asset category',
          'brand', 'model', 'purchase price', 'current value', 'assigned employee',
          'department', 'location', 'warranty start', 'warranty expiry',
          'storage capacity', 'storage type', 'ram', 'processor',
          'operating system', 'supplier', 'last maintenance', 'maintenance cost',
          'repair status', 'notes', 'sam qa column'
        );
    `,
  },
  {
    // A city name can exist in more than one country. Keep distinct resolved
    // coordinates for each country instead of reusing the first city/state hit.
    // This table is only a geocoding cache; rebuild it from saved locations after
    // changing its key so stale coordinates cannot override the source records.
    id: '020_city_location_country_cache',
    sql: `
      DELETE FROM city_locations;
      DROP INDEX IF EXISTS city_locations_unique;
      CREATE UNIQUE INDEX IF NOT EXISTS city_locations_country_unique
        ON city_locations (city_key, state_key, country_code);
    `,
  },
  {
    id: '021_hardware_assets_register',
    sql: `
      CREATE TABLE IF NOT EXISTS hardware_assets (
        id TEXT PRIMARY KEY,
        asset_id TEXT,
        serial TEXT,
        name TEXT,
        category TEXT,
        brand TEXT,
        model TEXT,
        quantity REAL,
        employee TEXT,
        department TEXT,
        location TEXT,
        asset_status TEXT,
        purchase_date TEXT,
        price REAL,
        current_value REAL,
        warranty_start TEXT,
        warranty_end TEXT,
        storage TEXT,
        storage_type TEXT,
        ram TEXT,
        processor TEXT,
        os TEXT,
        notes TEXT,
        source TEXT NOT NULL DEFAULT 'manual',
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS hardware_assets_name ON hardware_assets (name);
      CREATE INDEX IF NOT EXISTS hardware_assets_serial ON hardware_assets (serial);
    `,
  },
  {
    id: '022_budget_control_center',
    sql: `
      CREATE TABLE IF NOT EXISTS annual_budgets (
        id TEXT PRIMARY KEY,
        financial_year TEXT NOT NULL,
        initial_amount REAL NOT NULL DEFAULT 0,
        additions REAL NOT NULL DEFAULT 0,
        deductions REAL NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'INR',
        configured_by TEXT,
        configured_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS annual_budgets_year_unique ON annual_budgets (financial_year);

      CREATE TABLE IF NOT EXISTS budget_transactions (
        id TEXT PRIMARY KEY,
        financial_year TEXT NOT NULL,
        type TEXT NOT NULL,
        amount REAL,
        previous_value REAL,
        new_value REAL,
        difference REAL,
        reason TEXT,
        reference TEXT,
        description TEXT,
        source TEXT NOT NULL DEFAULT 'Manual',
        user_id TEXT,
        user_name TEXT,
        user_role TEXT,
        related_project TEXT,
        related_department TEXT,
        created_at TEXT NOT NULL,
        notification_id TEXT
      );
      CREATE INDEX IF NOT EXISTS budget_transactions_year ON budget_transactions (financial_year, created_at);
      CREATE INDEX IF NOT EXISTS budget_transactions_type ON budget_transactions (type);

      CREATE TABLE IF NOT EXISTS budget_allocations (
        id TEXT PRIMARY KEY,
        financial_year TEXT NOT NULL,
        assessment_id TEXT,
        amount REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'Excel Upload',
        created_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS budget_allocations_year ON budget_allocations (financial_year);
      CREATE INDEX IF NOT EXISTS budget_allocations_assessment ON budget_allocations (assessment_id);

      CREATE TABLE IF NOT EXISTS budget_notifications (
        id TEXT PRIMARY KEY,
        transaction_id TEXT,
        recipient_email TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS budget_notifications_tx ON budget_notifications (transaction_id);
    `,
  },
  {
    id: '028_separate_capex_opex_budgets',
    run: async () => {
      const addColumn = async (table, column, type) => {
        try {
          await exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
        } catch (error) {
          if (!/duplicate column|already exists/i.test(String(error.message))) throw error
        }
      }
      await addColumn('annual_budgets', 'cost_type', "TEXT NOT NULL DEFAULT 'CAPEX'")
      await addColumn('budget_transactions', 'cost_type', "TEXT NOT NULL DEFAULT 'CAPEX'")
      await exec('DROP INDEX IF EXISTS annual_budgets_year_unique')
      await exec('CREATE UNIQUE INDEX IF NOT EXISTS annual_budgets_year_type_unique ON annual_budgets (financial_year, cost_type)')
      await exec('CREATE INDEX IF NOT EXISTS budget_transactions_year_type ON budget_transactions (financial_year, cost_type, created_at)')
    },
  },
  {
    // The Hardware register now stores the full asset columns an IT service desk
    // exports. Existing rows keep every value: the new columns start null and
    // the older shared columns (asset_id, category, employee, serial, model,
    // location, department, notes, warranty_end, asset_status) are reused.
    id: '023_hardware_management',
    run: async () => {
      const addColumn = async (table, column, type) => {
        try {
          await exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
        } catch (error) {
          if (!/duplicate column|already exists/i.test(String(error.message))) throw error
        }
      }
      for (const [column, type] of [
        ['assigned_employee_number', 'TEXT'],
        ['model_display_name', 'TEXT'],
        ['ci', 'TEXT'],
        ['assigned_email', 'TEXT'],
        ['stockroom', 'TEXT'],
        ['po_number', 'TEXT'],
        ['vendor', 'TEXT'],
        ['lease_id', 'TEXT'],
        ['managed_by', 'TEXT'],
        ['company', 'TEXT'],
        ['sys_updated_by', 'TEXT'],
        ['u_asset_consolidate', 'TEXT'],
        ['dedupe_key', 'TEXT'],
        ['raw_row', 'TEXT'],
        ['source_headers', 'TEXT'],
        ['import_id', 'TEXT'],
      ]) {
        await addColumn('hardware_assets', column, type)
      }
      await exec('CREATE INDEX IF NOT EXISTS hardware_assets_asset_tag ON hardware_assets (asset_id)')
      await exec('CREATE INDEX IF NOT EXISTS hardware_assets_dedupe ON hardware_assets (dedupe_key)')
      await exec('CREATE INDEX IF NOT EXISTS hardware_assets_department ON hardware_assets (department)')
      await exec('CREATE INDEX IF NOT EXISTS hardware_assets_location ON hardware_assets (location)')
    },
  },
  {
    // Every Excel import belongs to exactly one module. The `imports` table is
    // the Budget import history, so the module is stored explicitly: a Hardware
    // import can never change the Budget page's workbook metadata. Existing
    // rows are Budget imports and are marked as such.
    id: '024_import_module_isolation',
    run: async () => {
      try {
        await exec("ALTER TABLE imports ADD COLUMN module TEXT NOT NULL DEFAULT 'assessments'")
      } catch (error) {
        if (!/duplicate column|already exists/i.test(String(error.message))) throw error
      }
      await exec("UPDATE imports SET module = 'assessments' WHERE module IS NULL OR TRIM(module) = ''")
      await exec('CREATE INDEX IF NOT EXISTS imports_module ON imports (module, created_at)')
    },
  },
  {
    // Migration 024 had to give old, unscoped imports a module value. Some
    // older Hardware uploads were stored in the shared imports table, so the
    // default marked their headers as Budget metadata. Reclassify only rows
    // whose persisted headers unambiguously identify a Hardware workbook.
    // Records and files are retained; only the owning module metadata changes.
    id: '025_reclassify_legacy_hardware_imports',
    run: async () => {
      const rows = await query("SELECT id, headers FROM imports WHERE module = 'assessments'")
      for (const row of rows) {
        let headers
        try {
          headers = JSON.parse(row.headers || '[]')
        } catch {
          continue
        }
        if (!looksLikeHardwareWorkbook(headers)) continue
        await query("UPDATE imports SET module = 'hardware' WHERE id = ? AND module = 'assessments'", [row.id])
      }
    },
  },
  {
    id: '026_budget_exchange_rate',
    run: async () => {
      await exec(`
        CREATE TABLE IF NOT EXISTS budget_exchange_rates (
          pair TEXT PRIMARY KEY,
          rate REAL NOT NULL,
          updated_by TEXT,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS budget_exchange_rate_history (
          id TEXT PRIMARY KEY,
          pair TEXT NOT NULL,
          previous_rate REAL,
          new_rate REAL NOT NULL,
          updated_by TEXT,
          updated_by_name TEXT,
          updated_by_role TEXT,
          source TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS budget_exchange_rate_history_pair
          ON budget_exchange_rate_history (pair, created_at);
      `)
      const existing = await one("SELECT pair FROM budget_exchange_rates WHERE pair = 'USD_INR'")
      if (!existing) {
        const now = new Date().toISOString()
        await query("INSERT INTO budget_exchange_rates (pair, rate, updated_at) VALUES ('USD_INR', 82, ?)", [now])
        await query(
          `INSERT INTO budget_exchange_rate_history
             (id, pair, previous_rate, new_rate, updated_by, updated_by_name, updated_by_role, source, created_at)
           VALUES (?, 'USD_INR', NULL, 82, NULL, 'System', 'system', 'Initial default', ?)`,
          [crypto.randomUUID(), now],
        )
      }
    },
  },
  {
    id: '027_dynamic_fy_spend_columns',
    run: async () => migrateLegacySpendFy(),
  },
  {
    // clear-data used to delete assessments while leaving their year-wise
    // periods behind. Those orphan rows held old FY'26 F values and could
    // pollute any period sum, so remove only rows that belong to no live
    // record and no recoverable recycle-bin snapshot.
    id: '028_cleanup_orphan_periods',
    run: async () => {
      await exec(`
        DELETE FROM assessment_periods
        WHERE record_id NOT IN (SELECT id FROM assessments)
          AND record_id NOT IN (
            SELECT record_id FROM recycle_bin
            WHERE module = 'assessments' AND record_id IS NOT NULL
          )
      `)
      await exec(`
        DELETE FROM custom_values
        WHERE record_id NOT IN (SELECT id FROM assessments)
          AND record_id NOT IN (SELECT id FROM hardware_assets)
          AND record_id NOT IN (SELECT id FROM software_assets)
          AND record_id NOT IN (
            SELECT record_id FROM recycle_bin WHERE record_id IS NOT NULL
          )
      `)
    },
  },
]

export async function migrate() {
  await exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `)

  // Only migrations that have not been applied are executed. Startup never
  // drops, recreates or truncates a table, so existing records always survive
  // a deployment.

  for (const migration of migrations) {
    const applied = await one('SELECT id FROM schema_migrations WHERE id = ?', [migration.id])
    if (applied) continue
    if (migration.run) await migration.run()
    else await exec(migration.sql)
    await query('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', [migration.id, new Date().toISOString()])
    console.log(`[brillo] applied migration ${migration.id}`)
  }
}
