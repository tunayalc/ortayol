import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

const python = process.env.ORTAYOL_TEST_PYTHON || (existsSync('../backend/.venv/bin/python') ? '../backend/.venv/bin/python' : 'python')
// Shards can run at the same time: each slot has its own ports, database and report (ORTAYOL_TEST_BUILT=1 reuses dist).
// Vite allows one preview per project by default; the shards only read the same finished build, so they may share it.
const slot = Number(process.env.ORTAYOL_TEST_SLOT || 0), api = 8011 + slot * 20, web = 5190 + slot
const build = process.env.ORTAYOL_TEST_BUILT ? '' : 'npm run build && '

export default defineConfig({
  outputDir: `test-results/run-${slot}`,
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: process.env.CI ? 10_000 : 5_000 },  // the shared runners are slower
  reporter: [['list'], ['junit', { outputFile: slot ? `test-results/ui-${slot}.xml` : 'test-results/ui.xml' }]],
  use: { baseURL: `http://127.0.0.1:${web}`, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'desktop', use: { viewport: { width: 1440, height: 1000 } } }, { name: 'mobile', use: { viewport: { width: 390, height: 844 } } }],
  webServer: [
    {
      command: `${python} -m uvicorn app.main:app --app-dir ../backend --host 127.0.0.1 --port ${api} --no-access-log`,
      url: `http://127.0.0.1:${api}/readyz`,
      env: { APP_ENVIRONMENT: 'test', GOOGLE_MAPS_API_KEY: '', GOOGLE_MAPS_CALLS_ENABLED: 'false', DATABASE_URL: `sqlite:///./test-results/ui${slot || ''}.sqlite3`, OSRM_BASE_URL: 'http://127.0.0.1:9', LLM_PROVIDER: 'disabled', TRANSIT_DOWNLOADS_ENABLED: 'false', TRANSIT_DATA_DIR: './test-results/no-timetables' },
      reuseExistingServer: false,
    },
    {
      command: `${build}npm run preview -- --host 127.0.0.1 --port ${web} --strictPort${slot ? ' --bypass-lock' : ''}`,
      url: `http://127.0.0.1:${web}`,
      env: { ORTAYOL_TEST_BACKEND_URL: `http://127.0.0.1:${api}` },
      reuseExistingServer: false,
    },
  ],
})
