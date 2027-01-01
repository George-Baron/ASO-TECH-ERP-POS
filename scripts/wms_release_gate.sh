#!/bin/bash
# WMS release gate. Run from the repo root with the local Postgres test cluster on port 5444 (see docs/WMS_RELEASE_CHECKLIST.md).
# Every line must say PASS before a release. Writes docs/WMS_LAST_GATE_RUN.txt.
cd "$(dirname "$0")/.."; out=docs/WMS_LAST_GATE_RUN.txt; : > $out; fail=0
run() { name="$1"; shift; if "$@" >/tmp/gate.$$ 2>&1; then echo "PASS  $name" | tee -a $out; else echo "FAIL  $name" | tee -a $out; tail -5 /tmp/gate.$$ | sed 's/^/        /' | tee -a $out; fail=1; fi; }
echo "WMS release gate, $(date -u +%Y-%m-%dT%H:%MZ), commit $(git rev-parse --short HEAD)" | tee -a $out
run "server suites (api, wms, locations, inbound, mobile, picking, packing, replenish, counting, command, readiness, manufacturing engineering, planning and execution)" bash -c 'cd render-server && npm test 2>&1 | tee /tmp/gate.npm | grep -q "^# fail 0" && ! grep -q "^# fail [1-9]" /tmp/gate.npm'
run "migrations: build, run twice, roll back 023 to 001, rebuild" bash render-server/test/wms_migrations.sh
run "phone page (scan.html)" timeout 300 python3 tests/scan_page_test.py
run "command centre page" timeout 200 python3 tests/command_page_test.py
run "warehouse tools page" timeout 200 python3 tests/warehouse_plus_page_test.py
run "manufacturing page" timeout 200 python3 tests/mfg_page_test.py
run "shop-floor page" timeout 200 python3 tests/shopfloor_page_test.py
run "report builder page" timeout 200 python3 tests/reports_page_test.py
run "branch type rules (warehouse has put-away, shop does not)" bash -c 'cd tests && timeout 200 python3 branch_kind_test.py'
run "stock overview (inventory, Overview tab)" bash -c 'cd tests && timeout 200 python3 stock_overview_test.py'
run "database growth (typed monthly tables, backfill, feed, summary, archive, restore)" bash render-server/test/wms_growth.sh
run "large reports page" bash -c 'timeout 100 python3 tests/bigreports_page_test.py'
run "app split into js/ files (order, offline cache, no clashes, boots)" bash -c 'timeout 100 python3 tests/split_integrity_test.py'
run "row-level security probe (who can read, write, escalate)" bash tests/rls_probe.sh
run "app-to-server connection (real gateway, real browser)" bash -c 'timeout 200 python3 tests/server_connection_test.py'
run "approval inbox page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/inbox_page_test.py'
run "stock (server) page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/stock_server_page_test.py'
run "purchasing (server) page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/procurement_page_test.py'
run "accounting (server) page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/accounting_page_test.py'
run "warehouse and manufacturing pages (real gateway, real browser)" bash -c 'timeout 200 python3 tests/warehouse_mfg_page_test.py'
run "sales page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/sales_page_test.py'
run "POS gateway page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/pos_gateway_page_test.py'
run "CRM page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/crm_page_test.py'
run "HR page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/hr_page_test.py'
run "Projects, helpdesk and logistics pages (real gateway, real browser)" bash -c 'timeout 200 python3 tests/projects_helpdesk_logistics_page_test.py'
run "Accounting extras page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/accounting_extras_page_test.py'
run "Procurement extras page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/procurement_extras_page_test.py'
run "Reports page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/reports_page_test.py'
run "Administration and My security pages (real gateway, real browser)" bash -c 'timeout 200 python3 tests/admin_page_test.py'
run "Requisitions, RFQs and product master page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/procurement_rfq_page_test.py'
run "Warehouse scan work page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/warehouse_scan_page_test.py'
run "Receiving sheet page (real gateway, real browser)" bash -c 'timeout 200 python3 tests/procurement_receipt_page_test.py'
run "Launcher and module navigation page (real gateway, real browser)" bash -c 'timeout 400 python3 tests/navigation_page_test.py'
run "sign-in history and lock panel (real gateway, real browser)" bash -c 'timeout 200 python3 tests/identity_panel_test.py'
run "sync safety (remembered sync, retry, 24h warning, server check, auto roll-over)" bash -c 'cd tests && timeout 200 python3 sync_safety_test.py'
run "stock index stays correct when updated incrementally" bash -c 'cd tests && timeout 200 python3 memo_incremental_test.py'
run "output escaping scan" python3 tests/escape_scan_test.py
run "SQL hardening (search_path, anon allow-list)" bash tests/hardening_sql_test.sh
run "no secrets in tracked files" python3 scripts/wms_secret_scan.py
if [ "$(cat index.html js/*.js | sha256sum | cut -d' ' -f1)" = "$(cut -d' ' -f1 docs/WMS_INDEX_BASELINE.sha256)" ]; then echo "PASS  app files (index.html and js/) unchanged since the baseline" | tee -a $out; else echo "WARN  index.html or js/ differs from docs/WMS_INDEX_BASELINE.sha256 (expected only if the main app was changed on purpose; re-run the app tests)" | tee -a $out; fi
[ $fail = 0 ] && echo "GATE: PASS" | tee -a $out || echo "GATE: FAIL" | tee -a $out
exit $fail
