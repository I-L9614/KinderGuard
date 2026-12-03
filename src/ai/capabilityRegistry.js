// Capability registry: every HTTP route of the app must be listed here with its AI coverage.
// tests/aiCapabilityRegistry.test.js fails when a route is added to src/routes without an entry, so a
// new feature has to be classified (built / plan / excluded) before it can ship. Classification does not
// enable anything by itself; tier 'permissions' (users, roles, access) needs server step-up before any AI path exists;
// 'security' (auth, sessions, TOTP) stays excluded from AI automation: only the BUILT actions have code, and all writes still need user confirmation.
export const AI_CAPABILITIES = {
  'POST /api/auth/refresh': { status: 'excluded', tier: 'security' },
  'POST /api/auth/logout': { status: 'excluded', tier: 'security' },
  'GET /api/auth/sessions': { status: 'excluded', tier: 'security' },
  'DELETE /api/auth/sessions/:id': { status: 'excluded', tier: 'security' },
  'POST /api/auth/step-up': { status: 'excluded', tier: 'security' },
  'GET /api/branches': { status: 'partial', tier: 'read', covers: 'branches_overview: name, status, manager, phone, address, max children (+ payer name for Admins only) with optional filters status, no payer, payer name (Admin only), name text (each must be written in the request; unknown/ambiguous names refused); CSV export of the shown rows only; no per-branch detail view, no license or agreement counts, no server-side full export; kind=property branches are not listed' },
  'POST /api/branches': { status: 'partial', tier: 'normal', covers: 'name, address, manager, phone, max children, status (3 values), contact emails (validated, max 10), and the payer link set only to an existing payer the user named exactly in the request (similar-named payers need an explicit pick from the card, name re-checked at confirm; a failed link after create is reported as partial, never as a clean success; cannot unlink); no kind change, no list filters, no export' },
  'PATCH /api/branches/:id': { status: 'partial', tier: 'normal', covers: 'name, address, manager, phone, max children, status (3 values), contact emails (validated, max 10), and the payer link set only to an existing payer the user named exactly in the request (similar-named payers need an explicit pick from the card, name re-checked at confirm; unlink on an existing branch only when the request says to remove the link, stale-checked against the stored payer); kind change daycare/property only on an existing branch, only with an explicit request phrase, daycare to property is NOT supported and is refused with a Hebrew explanation (a concurrent license create could be hidden; no durable invariant yet), property to daycare from the property list; legacy rows without a kind field fail closed on the stale check; list filters and export are on GET /api/branches' },
  'DELETE /api/branches/:id': { status: 'built', tier: 'sensitive', stepUp: true, covers: 'one branch by exact id (similar names need a choice); live dependents snapshot bound inside the controller after its claim; blocked by active agreements; pending cleanup reported' },
  'POST /api/import/payers-branches': { status: 'excluded', tier: 'bulk import, no AI path' },
  'GET /api/licenses': { status: 'partial', tier: 'read', covers: 'reports licenses_expiring, licenses_expired, licenses_all, licenses_no_file, licenses_missing (branches with no current license of a named type, or only an expired one; same rule as the Reports page by type; type required): max 50 rows, branch/type/dates/has-file, branch-scoped; optional branch and type filters (names must be written in the request; exact or unique match, ambiguous or unknown refused with a message), total vs the 50-row cap stated, CSV export of the shown rows only (client-side, no model); no free-text filter and no server-side full export' },
  'GET /api/licenses/:id/file': { status: 'partial', tier: 'read', covers: 'licenses_all report rows that have a file show an open button that calls this existing endpoint with the caller own permissions (branch scope enforced by the controller); not offered on the other reports, and the file content never goes to the model' },
  'GET /api/licenses/:id/history': { status: 'partial', tier: 'read', covers: 'report licenses_history: replaced licenses across the caller branches (max 50, newest first); with branch and type filters it lists the Replaced licenses of that type in that branch, newest first (a filtered list of replaced rows, not a chain; report licenses_chain follows replacedBy from the current license for ONE branch and ONE type written in the request, loads the newest 60 records (the real total is counted first; when more exist the card ends with an explicit incomplete-history row and unlinked rows are labelled as unlinked among the loaded records), labels rows that are not linked into that chain separately and stops with a stated message where the chain forks; capped at 50, total stated)' },
  'POST /api/licenses': { status: 'built', tier: 'normal', covers: 'Manual license creation. Replacing an Active license of the same branch+type is never silent: the first save is refused with the existing record details (409 renewal_required), and the replace only proceeds with an explicit approval pinned to the exact record reviewed (confirmRenewal + renewalOf); a stale approval or a lost pinned claim is refused (409 renewal_conflict), and a first-creation race converges to the same approval dialog. Fails closed (503) unless the live unique partial index on {branchId, licenseTypeId} (Active) exists; production index unverified, no migration written. Old file deletion stays an explicit choice (deleteOldFile)' },
  'DELETE /api/licenses/:id/file': { status: 'built', tier: 'sensitive' },
  'DELETE /api/licenses/:id': { status: 'built', tier: 'sensitive', note: 'moves the approval to the archive' },
  'GET /api/license-types': { status: 'built', tier: 'read', note: 'choice list license_types (names only, scoped to the caller branches)' },
  'POST /api/license-types': { status: 'built', tier: 'normal' },
  'DELETE /api/license-types/:id': { status: 'built', tier: 'sensitive', note: 'deactivates the type' },
  'GET /api/notifications': { status: 'built', tier: 'read', note: 'report notifications_open (open and in-progress, newest 50, branch-scoped)' },
  'PATCH /api/notifications/:id': { status: 'built', tier: 'normal' },
  'GET /api/push/key': { status: 'excluded', tier: 'security' },
  'POST /api/push/subscriptions': { status: 'excluded', tier: 'security' },
  'DELETE /api/push/subscriptions': { status: 'excluded', tier: 'security' },
  'GET /api/push/subscriptions/count': { status: 'excluded', tier: 'security' },
  'POST /api/push/test': { status: 'excluded', tier: 'security' },
  'GET /api/rent/summary': { status: 'partial', tier: 'read', covers: 'reports rent_month (all branches, one calendar month, not-handled first, 3 months back, up to 24 forward) and rent_active_totals only: per authority monthly and yearly totals and active-agreement count; report rent_agreements lists ACTIVE agreements (branch, payer, direction, frequency, scheduled amount, method, first due, cheque series end) with optional payer, branch and direction filters (traced to the request, max 50 rows, total stated, shown-rows CSV); no per-payment listing and no closed agreements; report rent_payments (Admin, read only, from the payments collection, no app route of its own): the scheduled payments of ONE branch written in the request (due date, amount, method, status, grouped flag), optionally one payer and one status only when written, max 60 rows, total stated; no cross-branch listing, no date-range filter, no cleared-date view' },
  'GET /api/misc/suppliers': { status: 'excluded', tier: 'read', note: 'miscellaneous payments: manual screen only, no AI path' },
  'POST /api/misc/suppliers': { status: 'excluded', tier: 'normal', note: 'miscellaneous payments: manual screen only, no AI path' },
  'PATCH /api/misc/suppliers/:id': { status: 'excluded', tier: 'normal', note: 'miscellaneous payments: manual screen only, no AI path' },
  'POST /api/misc/suppliers/:id/archive': { status: 'excluded', tier: 'normal', note: 'miscellaneous payments: manual screen only, no AI path' },
  'POST /api/misc/suppliers/:id/restore': { status: 'excluded', tier: 'normal', note: 'miscellaneous payments: manual screen only, no AI path' },
  'DELETE /api/misc/suppliers/:id': { status: 'excluded', tier: 'sensitive', note: 'miscellaneous payments: manual screen only, no AI path' },
  'GET /api/misc/report': { status: 'excluded', tier: 'read', note: 'misc report screen; the assistant reads the same data through its reports flow (misc_payments)' },
  'GET /api/misc/payments': { status: 'excluded', tier: 'read', note: 'miscellaneous payments: manual screen only, no AI path' },
  'POST /api/misc/payments': { status: 'excluded', tier: 'sensitive', note: 'miscellaneous payments: manual screen only, no AI path' },
  'PATCH /api/misc/payments/:id': { status: 'excluded', tier: 'sensitive', note: 'miscellaneous payments: manual screen only, no AI path' },
  'POST /api/misc/payments/:id/handed': { status: 'excluded', tier: 'normal', note: 'miscellaneous payments: manual screen only, no AI path' },
  'POST /api/misc/payments/:id/cleared': { status: 'excluded', tier: 'normal', note: 'miscellaneous payments: manual screen only, no AI path' },
  'POST /api/misc/payments/:id/revert': { status: 'excluded', tier: 'sensitive', note: 'miscellaneous payments: manual screen only, no AI path' },
  'POST /api/misc/payments/:id/cancel': { status: 'excluded', tier: 'sensitive', note: 'miscellaneous payments: manual screen only, no AI path' },
  'GET /api/rent/authorities': { status: 'built', tier: 'read', note: 'report authorities_overview (names, type, active agreement count)' },
  'POST /api/rent/authorities': { status: 'built', tier: 'normal' },
  'DELETE /api/rent/authorities/:id': { status: 'built', tier: 'sensitive' },
  'POST /api/rent/agreements': { status: 'partial', tier: 'sensitive', stepUp: true, covers: 'create with exact branch and payer ids, monthly amount, monthly/quarterly/annual/custom frequency (custom: each due date written in the request), optional quarterly/annual figures and deposited-cheque series (each traced to the request, anything untraced refuses the whole create), method, first due date and explicit direction; similar-named branch or payer needs a pick on the card (not both at once), duplicate active agreement refused; documents are not attached at creation' },
  'PATCH /api/rent/agreements/:id': { status: 'partial', tier: 'normal', covers: 'monthly, quarterly and annual amounts (each only when the number and the word quarterly/annual are in the request), frequency, payment method, first due date and direction (only when the request says who pays whom; the card warns that a flip reinterprets all existing payments) (step-up, stale-version check); the series replaces the whole stored series (all three values shown)' },
  'POST /api/rent/agreements/:id/close': { status: 'built', tier: 'sensitive' },
  'POST /api/rent/agreements/:id/documents': { status: 'built', tier: 'normal', note: 'content-hash duplicate warning is partial: files saved through the AI worker carry a stored hash; older or manual files are compared only when same-named (bounded storage reads); different-named unhashed files are not checked' },
  'GET /api/rent/agreements/:id/documents/:docId': { status: 'built', tier: 'read', note: 'download link in the AI documents panel, opens the existing authenticated route' },
  'DELETE /api/rent/agreements/:id/documents/:docId': { status: 'built', tier: 'sensitive' },
  'GET /api/rent/payment-groups': { status: 'partial', tier: 'read', covers: 'live groups (up to 50) are given to the proposal as context and shown on cards; no standalone read report or authority filter' },
  'POST /api/rent/payment-groups': { status: 'built', tier: 'normal' },
  'POST /api/rent/payment-groups/:id/handed': { status: 'built', tier: 'sensitive' },
  'POST /api/rent/payment-groups/:id/cleared': { status: 'built', tier: 'sensitive' },
  'GET /api/rent/reports/paid': { status: 'partial', tier: 'read', covers: 'report rent_paid_summary: current Israeli year, due-date mode, all authorities, cleared vs outstanding totals per authority; no custom range, no cleared-date mode, no per-branch split, no authority filter' },
  'PATCH /api/rent/payments/:id': { status: 'built', tier: 'sensitive', stepUp: true, covers: 'amount and due date of a Pending, non-grouped payment, bound to the before values; grouped payments stay manual' },
  'POST /api/rent/payment-groups/:id/cancel': { status: 'built', tier: 'sensitive' },
  'POST /api/rent/payment-groups/:id/revert': { status: 'built', tier: 'sensitive' },
  'POST /api/rent/payments/:id/revert': { status: 'built', tier: 'sensitive' },
  'POST /api/rent/payments/:id/handed': { status: 'built', tier: 'normal' },
  'POST /api/rent/payments/:id/cleared': { status: 'built', tier: 'normal' },
  'GET /api/tasks': { status: 'built', tier: 'normal' },
  'POST /api/tasks': { status: 'built', tier: 'normal' },
  'POST /api/tasks/viewed': { status: 'excluded', tier: 'normal' }, // UI badge marker, not an AI action
  'GET /api/tasks/assignable-users': { status: 'excluded', tier: 'normal' }, // UI recipient-picker feed, not an AI action
  'PATCH /api/tasks/:id': { status: 'built', tier: 'normal' },
  'DELETE /api/tasks/:id': { status: 'built', tier: 'sensitive' },
  'POST /api/users/login': { status: 'excluded', tier: 'security' },
  'POST /api/users/register': { status: 'excluded', tier: 'security' },
  'POST /api/users/password/forgot': { status: 'excluded', tier: 'security' },
  'POST /api/users/password/reset': { status: 'excluded', tier: 'security' },
  'GET /api/users/me': { status: 'built', tier: 'read', covers: 'report my_profile: the caller own name, email, role, AI flag and branches; never a password, token or another user' },
  'GET /api/users': { status: 'partial', tier: 'read', covers: 'team_overview: name, role, AI flag, branch names for up to 50 users (total stated) with optional filters role, AI flag, branch name, name text (each must be written in the request; unknown or ambiguous branch refused); no emails; the generic CSV button exports the shown rows, and when the total exceeds 50 a second button runs a server-side export of the whole filtered list (Admin only, no model, no emails, cap 500 with the cap stated)' },
  'PUT /api/users/me/notification-prefs': { status: 'excluded', tier: 'normal', covers: 'each user own notification choice is changed in settings only, not through the assistant' },
  'PATCH /api/users/:id/ai-access': { status: 'excluded', tier: 'permissions', note: 'admin screen switch for the AI permission of an existing user; deliberately not reachable through the assistant itself' },
  'POST /api/users': { status: 'built', tier: 'permissions', stepUp: true, covers: 'create user: name, email, role, branches, AI flag, initial password typed on the secure card' },
};
// AI-router routes (not app routes): kept apart so the app-route coverage gate stays exact, but listed in the matrix.
export const AI_ROUTER_CAPABILITIES = {
  'POST /api/ai/tasks/file-propose': { status: 'partial', tier: 'normal', covers: 'Optional consent-gated Claude pre-check (POST /api/ai/files/preflight with the tab mode; xlsx/docx/csv; same shape for the Branches, Team, Tasks and Licenses file routes). Advisory only: it does not review or approve anything, and the user can bypass it explicitly. The sha256 only binds the row choices to the exact uploaded bytes. Row choices are explicit: keep both rows (same place or different), omit, or an explicit duplicate-record merge with a per-column pick; a model question never defaults to merging, and rows of the same branch are not treated as the same task, license or user. AI-router file intake (no model): xlsx/docx/csv/tsv/txt rows into create_task cards, max 20 rows in chunks of 5, calendar-valid dates only, per-row review. PDF or image intake (read right away with no send-approval step, never with preflight edits): Claude only turns the document into rows, which then pass the same local row validation as Excel rows and per-card confirm; real model read quality unverified (mock tests only), first 20 rows only; old formats not read' },
  'POST /api/ai/team/file-propose': { status: 'partial', tier: 'permissions', stepUp: true, covers: 'Optional consent-gated Claude pre-check (POST /api/ai/files/preflight with the tab mode; xlsx/docx/csv; same shape for the Branches, Team, Tasks and Licenses file routes). Advisory only: it does not review or approve anything, and the user can bypass it explicitly. The sha256 only binds the row choices to the exact uploaded bytes. Row choices are explicit: keep both rows (same place or different), omit, or an explicit duplicate-record merge with a per-column pick; a model question never defaults to merging, and rows of the same branch are not treated as the same task, license or user. AI-router file intake (no model), Admin only: rows into sensitive create_user cards, no password in the file, unknown role refused. PDF or image intake (read right away with no send-approval step, never with preflight edits): Claude only turns the document into rows, which then pass the same local row validation as Excel rows and per-card confirm; real model read quality unverified (mock tests only), first 20 rows only; old formats not read' },
  'POST /api/ai/licenses/file-propose': { status: 'partial', tier: 'sensitive', stepUp: true, covers: 'Optional consent-gated Claude pre-check (POST /api/ai/files/preflight with the tab mode; xlsx/docx/csv; same shape for the Branches, Team, Tasks and Licenses file routes). Advisory only: it does not review or approve anything, and the user can bypass it explicitly. The sha256 only binds the row choices to the exact uploaded bytes. Row choices are explicit: keep both rows (same place or different), omit, or an explicit duplicate-record merge with a per-column pick; a model question never defaults to merging, and rows of the same branch are not treated as the same task, license or user. AI-router file intake (no model) into sensitive create_license cards: writes no file, never renews, refuses if an Active license exists at propose and confirm. Fails closed (503) unless the live unique partial index on {branchId, licenseTypeId} (Active) exists; production index unverified, no migration written. PDF or image intake (read right away with no send-approval step, never with preflight edits): Claude only turns the document into rows, which then pass the same local row validation as Excel rows and per-card confirm; real model read quality unverified (mock tests only), first 20 rows only; old formats not read' },
  'POST /api/ai/reports/export-licenses': { status: 'partial', tier: 'read', covers: 'server export of the filtered license list beyond the 50 shown, same branch scope as the report, branch and type must resolve to one name, no model, cap 500 stated with truncation, plus a traced free-text branch-name contains filter (several branches allowed)' },
  'GET /api/ai/choices': { status: 'built', tier: 'read', covers: 'read-only name lists (license types, branches, authorities, suppliers, users) shown as choice buttons, scoped like the reports, Admin-only topics stay Admin-only, capped at 60' },
  'POST /api/ai/reports/export-team': { status: 'partial', tier: 'read', covers: 'Admin-only server export of the filtered team list, no model, no emails, cap 500 (stated, truncation stated)' },
};
export const STATUSES = ['built', 'partial', 'plan', 'excluded'];
export const TIERS = ['read', 'normal', 'sensitive', 'security', 'permissions', 'bulk import, no AI path'];

// Release gate. The route-coverage test only detects routes that were never classified; it does not
// prove the assistant can actually do them. "Full business coverage" may be claimed only when no entry
// is still 'plan' or 'partial' (a subset of the route's operations, filters or export). Run `npm run ai:coverage`: exit 0 means complete, exit 1 lists what remains.
export const coverageGate = (registry = AI_CAPABILITIES) => {
  const remaining = Object.entries(registry).filter(([, v]) => v.status === 'plan' || v.status === 'partial').map(([k]) => k);
  const partial = Object.entries(registry).filter(([, v]) => v.status === 'partial').map(([k, v]) => `${k} (${v.covers || 'subset only'})`);
  const built = Object.values(registry).filter((v) => v.status === 'built').length;
  return { complete: remaining.length === 0, built, partial, remaining, total: Object.keys(registry).length };
};
