// ---------------- User management (admin only, via Edge Function) ----------------
let allUsers = [];

async function loadUsersAdmin(){
  const { data, error } = await sb.functions.invoke('admin-users', { body: { action: 'list' } });
  if (error || !data || data.error){
    showToast('Could not load users', await functionErrorMessage(data, error, 'Unknown error'), 'danger');
    return;
  }
  allUsers = data.users || [];
}

// ---------------- Guard leave (set/edit/end a leave window) ----------------
// Enforcement itself lives in the database (check_guard_not_on_leave(), a trigger on
// attendance) so it can't be bypassed by any clock-in path - this modal is purely how an
// admin records or changes a leave window.
let leaveModalGuardId = null;
function openLeaveModal(guardId, label){
  leaveModalGuardId = guardId;
  const existing = leaveRecords.find(l => l.guardId === guardId);
  document.getElementById('leaveModalGuardName').textContent = label;
  document.getElementById('leaveStartDate').value = existing ? existing.startDate : new Date().toISOString().slice(0, 10);
  document.getElementById('leaveEndDate').value = existing ? existing.endDate : '';
  document.getElementById('leaveReason').value = existing ? (existing.reason || '') : '';
  document.getElementById('leaveModalStatus').textContent = '';
  document.getElementById('leaveModalEndNowBtn').style.display = existing ? 'inline-block' : 'none';
  clearFieldError('leaveStartDate'); clearFieldError('leaveEndDate');
  document.getElementById('leaveModalBg').classList.add('show');
}
document.getElementById('leaveModalCancelBtn').addEventListener('click', () => {
  document.getElementById('leaveModalBg').classList.remove('show');
  leaveModalGuardId = null;
});
document.getElementById('leaveModalEndNowBtn').addEventListener('click', async () => {
  const existing = leaveRecords.find(l => l.guardId === leaveModalGuardId);
  if (!existing) return;
  if (!confirm('End this leave now? The guard will be able to clock in again immediately.')) return;
  const { error } = await sb.from('leave_records').delete().eq('id', existing.id);
  if (error){ showToast('Could not end leave', error.message, 'danger'); return; }
  document.getElementById('leaveModalBg').classList.remove('show');
  leaveModalGuardId = null;
  showToast('Leave ended', '', 'success');
  await loadLeaveRecords();
  renderUsersTable();
});
document.getElementById('leaveModalSaveBtn').addEventListener('click', async () => {
  const guardId = leaveModalGuardId;
  if (!guardId) return;
  const statusEl = document.getElementById('leaveModalStatus');
  const startDate = document.getElementById('leaveStartDate').value;
  const endDate = document.getElementById('leaveEndDate').value;
  const reason = document.getElementById('leaveReason').value.trim();
  const ok = validateFields([
    { id: 'leaveStartDate', test: !!startDate, message: 'Start date is required.' },
    { id: 'leaveEndDate', test: !!endDate && endDate >= startDate, message: 'End date is required and must be on or after the start date.' }
  ]);
  if (!ok) return;
  const guard = allUsers.find(u => u.id === guardId);
  if (!guard || !guard.site_id){ statusEl.textContent = 'This guard has no site assigned yet.'; return; }
  const btn = document.getElementById('leaveModalSaveBtn');
  btn.disabled = true; statusEl.textContent = 'Saving…';
  const existing = leaveRecords.find(l => l.guardId === guardId);
  const payload = { guard_id: guardId, site_id: guard.site_id, start_date: startDate, end_date: endDate, reason: reason || null };
  const { error } = existing
    ? await sb.from('leave_records').update(payload).eq('id', existing.id)
    : await sb.from('leave_records').insert({ ...payload, created_by: session.user.id });
  btn.disabled = false;
  if (error){ statusEl.textContent = 'Could not save — ' + error.message; return; }
  document.getElementById('leaveModalBg').classList.remove('show');
  leaveModalGuardId = null;
  showToast('Leave saved', '', 'success');
  await loadLeaveRecords();
  renderUsersTable();
});

function renderUsersTable(){
  const guardToggle = document.getElementById('guardSignOutToggle');
  if (guardToggle && !guardToggle.dataset.wired && profile && profile.org_id){
    guardToggle.dataset.wired = '1';
    sb.from('organizations').select('guard_sign_out_enabled').eq('id', profile.org_id).single()
      .then(({ data }) => { guardToggle.checked = !data || data.guard_sign_out_enabled !== false; });
    guardToggle.addEventListener('change', async () => {
      guardToggle.disabled = true;
      const { error } = await sb.from('organizations').update({ guard_sign_out_enabled: guardToggle.checked }).eq('id', profile.org_id);
      guardToggle.disabled = false;
      if (error){ guardToggle.checked = !guardToggle.checked; showToast('Could not save', error.message, 'danger'); return; }
      guardSignOutEnabled = guardToggle.checked;
      showToast(guardToggle.checked ? 'Guards can now sign out' : 'Guards can no longer sign out', '', 'success');
    });
  }
  const body = document.getElementById('usersTableBody');
  if (!body) return;
  if (!allUsers.length){
    body.innerHTML = '<tr><td colspan="7" style="font-family:var(--sans); color:var(--muted);">No users yet.</td></tr>';
    return;
  }
  const searchEl = document.getElementById('userSearch');
  const q = (searchEl ? searchEl.value : '').toLowerCase().trim();
  const filtered = q ? allUsers.filter(u => {
    const site = sites.find(s => s.id === u.site_id);
    return (u.full_name || '').toLowerCase().includes(q)
      || (u.email || '').toLowerCase().includes(q)
      || (u.employee_number || '').toLowerCase().includes(q)
      || (u.phone || '').toLowerCase().includes(q)
      || (u.role || '').toLowerCase().includes(q)
      || (site ? site.name.toLowerCase().includes(q) : false);
  }) : allUsers;
  if (!filtered.length){
    body.innerHTML = '<tr><td colspan="7" style="font-family:var(--sans); color:var(--muted);">No users match.</td></tr>';
    return;
  }
  const sorted = filtered.slice().sort((a,b) => (a.full_name || a.email).localeCompare(b.full_name || b.email));
  body.innerHTML = sorted.map(u => {
    const site = sites.find(s => s.id === u.site_id);
    const isSelf = session && u.id === session.user.id;
    const safeLabel = escapeHtmlForPrint(u.full_name || u.email);
    const onLeave = u.role === 'guard' ? activeLeaveFor(u.id) : null;
    const leaveBadge = onLeave
      ? `<div class="result-meta" style="color:var(--warn); margin-top:2px;">On leave until ${new Date(onLeave.endDate + 'T00:00:00').toLocaleDateString()}</div>` : '';
    return `
      <tr>
        <td style="font-family:var(--sans); font-weight:600;">${escapeHtmlForPrint(u.full_name || '—')}${leaveBadge}</td>
        <td>${u.role === 'guard' && u.employee_number ? escapeHtmlForPrint(u.employee_number) : '<span class="result-meta">—</span>'}</td>
        <td>${u.phone ? escapeHtmlForPrint(u.phone) : '<span class="result-meta">—</span>'}</td>
        <td style="font-family:var(--sans); color:var(--muted);">${escapeHtmlForPrint(u.email)}</td>
        <td>${escapeHtmlForPrint(u.role || '—')}${u.deactivated ? ' <span class="st st-warn" style="margin-left:4px;">Deactivated</span>' : ''}</td>
        <td style="font-family:var(--sans);">${escapeHtmlForPrint(site ? site.name : '—')}</td>
        <td>${u.created_at ? new Date(u.created_at).toLocaleDateString() : '—'}</td>
        <td style="text-align:right;">
          <button class="btn um-manage-btn" data-manage-user="${u.id}" aria-haspopup="dialog" aria-label="Manage ${safeLabel}"><svg class="icon" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>Manage</button>
        </td>
      </tr>
    `;
  }).join('');

  body.querySelectorAll('[data-manage-user]').forEach(btn => {
    btn.addEventListener('click', () => openUserManageModal(btn.dataset.manageUser));
  });

}

// ---------------- Users: the Manage panel ----------------
// One "Manage" button per person opens this panel: their editable details (employee number,
// phone) and every action that used to sit in the table row. Delete is kept apart at the bottom.
// Small stroke icons for the Manage panel (styled inline so the panel looks right on its own).
const UM_ICON = {
  key:   '<path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"/>',
  face:  '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01M15 9h.01"/>',
  cal:   '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  ban:   '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  redo:  '<path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/>',
  trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/>'
};
function userManageHtml(u, isSelf, onLeave){
  const site = sites.find(s => s.id === u.site_id);
  const safeLabel = escapeHtmlForPrint(u.full_name || u.email);
  const isGuard = u.role === 'guard';
  const btnStyle = 'display:flex; align-items:center; justify-content:flex-start; gap:9px; width:100%; padding:10px 12px; font-size:12.5px; font-weight:600; text-align:left;';
  const act = (attrs, icon, label, tip, cls) =>
    `<button type="button" class="btn um-action${cls ? ' ' + cls : ''}" ${attrs} data-user-label="${safeLabel}" title="${escapeHtmlForPrint(tip)}" style="${btnStyle}">`
    + `<svg class="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex:0 0 16px;">${UM_ICON[icon]}</svg>`
    + `<span>${label}</span></button>`;
  const actions = [
    act(`data-reset-pw="${u.id}"`, 'key', 'Reset password', 'Set a new password for this person'),
    isGuard ? act(`data-reset-face="${u.id}"`, 'face', 'Reset face', 'Clear their enrolled face; they enroll again at their next clock-in') : '',
    isGuard ? act(`data-manage-leave="${u.id}"`, 'cal', onLeave ? 'Edit leave' : 'Mark on leave', onLeave ? 'On leave until ' + new Date(onLeave.endDate + 'T00:00:00').toLocaleDateString() : 'Record leave dates') : '',
    isSelf ? '' : (u.deactivated
      ? act(`data-reactivate-user="${u.id}"`, 'redo', 'Reactivate', 'Let them sign in again')
      : act(`data-deactivate-user="${u.id}"`, 'ban', 'Deactivate', 'Blocks sign-in; all history is kept'))
  ].filter(Boolean).join('');
  const secTitle = 'font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:.4px; color:var(--muted); margin-bottom:8px;';
  const section = 'border-top:1px solid var(--border); margin-top:16px; padding-top:14px;';
  const inputStyle = 'width:100%; box-sizing:border-box;';
  return `
    <div class="um-name" style="font-size:16px; font-weight:600;">${escapeHtmlForPrint(u.full_name || '—')}${u.deactivated ? ' <span class="st st-warn" style="margin-left:4px;">Deactivated</span>' : ''}</div>
    <div class="result-meta" style="margin-top:2px;">${escapeHtmlForPrint(u.role || '—')}${site ? ' · ' + escapeHtmlForPrint(site.name) : ''} · ${escapeHtmlForPrint(u.email)}</div>

    <div style="${section}">
      <div style="${secTitle}">Details</div>
      <div style="display:grid; grid-template-columns:${isGuard ? '1fr 1fr' : '1fr'}; gap:10px; margin-bottom:12px;">
        ${isGuard ? `<div><div class="field-label" style="margin-top:0;">Employee #</div><input type="text" id="umEmpNum" value="${escapeHtmlForPrint(u.employee_number || '')}" placeholder="—" style="${inputStyle}"></div>` : ''}
        <div><div class="field-label" style="margin-top:0;">Phone</div><input type="tel" id="umPhone" value="${escapeHtmlForPrint(u.phone || '')}" placeholder="—" style="${inputStyle}"></div>
      </div>
      <button type="button" class="btn btn-primary" id="umSaveBtn" style="width:auto; padding:8px 18px;">Save changes</button>
    </div>

    <div style="${section}">
      <div style="${secTitle}">Actions</div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">${actions}</div>
    </div>

    ${isSelf ? '' : `
    <div style="${section}">
      ${act(`data-del-user="${u.id}"`, 'trash', 'Delete user', 'Permanently removes their login and profile. This can\'t be undone', 'is-danger')}
    </div>`}`;
}
function closeUserManageModal(){
  const bg = document.getElementById('userManageModalBg');
  if (bg) bg.classList.remove('show');
}
function openUserManageModal(userId){
  const u = allUsers.find(x => x.id === userId);
  if (!u) return;
  const isSelf = !!(session && u.id === session.user.id);
  const onLeave = u.role === 'guard' ? activeLeaveFor(u.id) : null;
  const bodyEl = document.getElementById('userManageBody');
  bodyEl.innerHTML = userManageHtml(u, isSelf, onLeave);

  document.getElementById('umSaveBtn').addEventListener('click', async () => {
    const saveBtn = document.getElementById('umSaveBtn');
    const phoneEl = document.getElementById('umPhone');
    const empEl = document.getElementById('umEmpNum');
    const phone = phoneEl.value.trim();
    if (phone && !isValidPhone(phone)){
      showToast('Could not save', 'Enter a valid phone number (at least 9 digits), or leave it blank.', 'danger');
      return;
    }
    const patch = { phone: phone || null };
    if (empEl) patch.employee_number = empEl.value.trim() || null;
    saveBtn.disabled = true;
    const { error } = await sb.from('profiles').update(patch).eq('id', u.id);
    saveBtn.disabled = false;
    if (error){ showToast('Could not save changes', error.message, 'danger'); return; }
    Object.assign(u, patch);
    showToast('Changes saved', '', 'success');
    renderUsersTable();          // refresh the row behind the panel; the panel stays open
  });
  wireUserActionButtons(bodyEl);
  document.getElementById('userManageModalBg').classList.add('show');
}
document.getElementById('userManageCloseBtn').addEventListener('click', closeUserManageModal);
document.getElementById('userManageModalBg').addEventListener('click', e => { if (e.target.id === 'userManageModalBg') closeUserManageModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeUserManageModal(); });

function wireUserActionButtons(root){
  root.querySelectorAll('[data-reset-face]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const label = btn.dataset.userLabel;
      if (!confirm(`Clear ${label}'s enrolled face? They'll enroll a new one the next time they clock in.`)) return;
      const { error } = await sb.from('profiles').update({ face_descriptor: null }).eq('id', btn.dataset.resetFace);
      if (error){ showToast('Could not reset face enrollment', error.message, 'danger'); return; }
      showToast('Face enrollment cleared', '', 'success');
    });
  });

  root.querySelectorAll('[data-manage-leave]').forEach(btn => {
    btn.addEventListener('click', () => { closeUserManageModal(); openLeaveModal(btn.dataset.manageLeave, btn.dataset.userLabel); });
  });

  root.querySelectorAll('[data-del-user]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const label = btn.dataset.userLabel;
      if (!confirm(`Delete the account for "${label}"? This permanently removes their login and profile. This can't be undone.`)) return;
      btn.disabled = true;
      const { data, error } = await sb.functions.invoke('admin-users', { body: { action: 'delete', user_id: btn.dataset.delUser } });
      if (error || !data || data.error){
        // A blocked delete comes back as a non-2xx response, so its JSON body lives on the
        // error, not on `data` - read it once, ourselves, so we can also see has_history
        // (functionErrorMessage reads the same body for its fallback path, so it must not
        // run first, or there'd be nothing left to read here).
        let body = data && data.error ? data : null;
        if (!body && error && error.context && typeof error.context.json === 'function'){
          try{ body = await error.context.json(); }catch(e){}
        }
        const msg = (body && body.error) || (error && error.message) || 'Unknown error';
        const hasHistory = !!(body && body.has_history);
        if (hasHistory && confirm(msg + '\n\nDeactivate them now instead?')){
          const r2 = await sb.functions.invoke('admin-users', { body: { action: 'deactivate', user_id: btn.dataset.delUser } });
          if (r2.error || !r2.data || r2.data.error){
            showToast('Could not deactivate user', await functionErrorMessage(r2.data, r2.error, 'Unknown error'), 'danger');
          } else {
            showToast('User deactivated', `${label} can no longer sign in. Their records are unchanged.`, 'success');
            await loadUsersAdmin(); closeUserManageModal(); renderUsersTable();
          }
        } else {
          showToast('Could not delete user', msg, 'danger');
        }
        btn.disabled = false;
        return;
      }
      showToast('User deleted', `${label} was removed.`, 'success');
      await loadUsersAdmin();
      closeUserManageModal(); renderUsersTable();
    });
  });

  root.querySelectorAll('[data-deactivate-user]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const label = btn.dataset.userLabel;
      if (!confirm(`Deactivate "${label}"? They won't be able to sign in until reactivated. Nothing else changes - their history stays exactly as it is.`)) return;
      btn.disabled = true;
      const { data, error } = await sb.functions.invoke('admin-users', { body: { action: 'deactivate', user_id: btn.dataset.deactivateUser } });
      btn.disabled = false;
      if (error || !data || data.error){
        showToast('Could not deactivate user', await functionErrorMessage(data, error, 'Unknown error'), 'danger');
        return;
      }
      showToast('User deactivated', `${label} can no longer sign in.`, 'success');
      await loadUsersAdmin();
      closeUserManageModal(); renderUsersTable();
    });
  });

  root.querySelectorAll('[data-reactivate-user]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const label = btn.dataset.userLabel;
      btn.disabled = true;
      const { data, error } = await sb.functions.invoke('admin-users', { body: { action: 'reactivate', user_id: btn.dataset.reactivateUser } });
      btn.disabled = false;
      if (error || !data || data.error){
        showToast('Could not reactivate user', await functionErrorMessage(data, error, 'Unknown error'), 'danger');
        return;
      }
      showToast('User reactivated', `${label} can sign in again.`, 'success');
      await loadUsersAdmin();
      closeUserManageModal(); renderUsersTable();
    });
  });

  root.querySelectorAll('[data-reset-pw]').forEach(btn => {
    btn.addEventListener('click', () => { closeUserManageModal(); openResetPasswordModal(btn.dataset.resetPw, btn.dataset.userLabel); });
  });
}

let resetPasswordUserId = null;

function openResetPasswordModal(userId, label){
  resetPasswordUserId = userId;
  document.getElementById('resetPasswordSub').textContent = `Setting a new password for ${label}.`;
  document.getElementById('resetPasswordError').style.display = 'none';
  document.getElementById('resetPasswordNew').value = '';
  document.getElementById('resetPasswordConfirm').value = '';
  document.getElementById('resetPasswordModalBg').classList.add('show');
}

document.getElementById('resetPasswordCancelBtn').addEventListener('click', () => {
  document.getElementById('resetPasswordModalBg').classList.remove('show');
});

document.getElementById('resetPasswordSubmitBtn').addEventListener('click', async () => {
  const pw = document.getElementById('resetPasswordNew').value;
  const confirmPw = document.getElementById('resetPasswordConfirm').value;
  const errEl = document.getElementById('resetPasswordError');
  errEl.style.display = 'none';
  if (pw.length < 6){
    errEl.textContent = 'Password must be at least 6 characters.';
    errEl.style.display = 'block';
    return;
  }
  if (pw !== confirmPw){
    errEl.textContent = 'Passwords do not match.';
    errEl.style.display = 'block';
    return;
  }
  const btn = document.getElementById('resetPasswordSubmitBtn');
  btn.disabled = true;
  const { data, error } = await sb.functions.invoke('admin-users', { body: { action: 'set_password', user_id: resetPasswordUserId, new_password: pw } });
  btn.disabled = false;
  if (error || !data || data.error){
    errEl.textContent = await functionErrorMessage(data, error, 'Unknown error');
    errEl.style.display = 'block';
    return;
  }
  document.getElementById('resetPasswordModalBg').classList.remove('show');
  showToast('Password updated', '', 'success');
});

// ---------------- Auth ----------------
let authMode = 'signin';
let authSignupRole = 'guard';

// ---- welcome page (where the email confirmation link lands) ----
const WELCOME_MODE = new URLSearchParams(window.location.search).get('welcome') === '1';
function welcomeRedirectUrl(){
  return window.location.origin + window.location.pathname.replace(/index\.html$/, '') + '?welcome=1';
}
async function showWelcomePage(){
  const gate = document.getElementById('welcomeGate');
  const logo = document.querySelector('.brand-logo');
  if (logo) document.getElementById('welcomeLogo').src = logo.getAttribute('src');
  const titleEl = document.getElementById('welcomeTitle');
  const companyEl = document.getElementById('welcomeCompany');
  const msgEl = document.getElementById('welcomeMsg');
  let msg = 'Your email is confirmed. Sign in to get started.';

  const linkError = /error=|error_description=/.test(window.location.hash);
  if (linkError){
    titleEl.textContent = 'This link has expired';
    msg = 'This confirmation link has expired or was already used. If you have already confirmed your email, just sign in.';
  } else {
    const r = await sb.auth.getSession().catch(() => ({ data: null }));
    const sess = r && r.data && r.data.session;
    const meta = (sess && sess.user && sess.user.user_metadata) || {};
    const orgName = String(meta.org_name || '').trim();
    if (sess && orgName){
      // First admin: the company they typed at sign-up is created now (safe to repeat: it does nothing if they already have one).
      const { data: prof } = await sb.from('profiles').select('org_id').eq('id', sess.user.id).single();
      let ready = !!(prof && prof.org_id);
      clearPendingCompany();   // first, so a second open tab of the app does not try to create it as well
      if (prof && !prof.org_id){
        const { data: newOrgId, error: coErr } = await sb.rpc('create_organization', { p_org_name: orgName });
        if (coErr) ready = false;
        else if (newOrgId) ready = true;
        else {
          // No new company came back: another tab may have just created it. Check.
          const { data: again } = await sb.from('profiles').select('org_id').eq('id', sess.user.id).single();
          ready = !!(again && again.org_id);
        }
      }
      companyEl.textContent = orgName;
      companyEl.style.display = 'block';
      msg = ready
        ? "Your email is confirmed and your company is set up. You're its first admin — sign in to invite your team."
        : 'Your email is confirmed, but we couldn\'t set up the company automatically. Sign in, tap "Have an admin code?", then "Create your company instead".';
    } else if (sess){
      const first = String(meta.full_name || '').trim().split(/\s+/)[0];
      if (first) companyEl.textContent = first, companyEl.style.display = 'block';
    }
  }
  msgEl.textContent = msg;
  gate.classList.add('show');
}
document.getElementById('welcomeBackBtn').addEventListener('click', async () => {
  try{ history.replaceState(null, '', window.location.pathname); }catch(e){}
  await sb.auth.signOut().catch(() => {});
  window.location.replace(window.location.pathname);
});

// ---- company creation that has to wait for email confirmation ----
const PENDING_COMPANY_KEY = 'onpatrol_pending_company';
function savePendingCompany(email, orgName){
  try{ localStorage.setItem(PENDING_COMPANY_KEY, JSON.stringify({ email: String(email).toLowerCase(), orgName, at: Date.now() })); }catch(e){}
}
function readPendingCompany(){
  try{
    const v = JSON.parse(localStorage.getItem(PENDING_COMPANY_KEY) || 'null');
    if (!v || !v.orgName || Date.now() - v.at > 14 * 24 * 60 * 60 * 1000) return null;
    return v;
  }catch(e){ return null; }
}
function clearPendingCompany(){ try{ localStorage.removeItem(PENDING_COMPANY_KEY); }catch(e){} }
let notificationInterval = null;
let notifSweepInterval = null;
let alertPollInterval = null;
let livePolling = false;
let notifChannelStatus = 'idle';

function showAuthGate(message){
  document.getElementById('authGate').classList.add('show');
  document.getElementById('userBadge').style.display = 'none';
  if (message){
    const errEl = document.getElementById('authError');
    errEl.textContent = message;
    errEl.style.color = 'var(--danger)';
    errEl.style.display = 'block';
  }
}

function setAuthSignupRole(role){
  authSignupRole = role;
  document.getElementById('authRoleGuardBtn').classList.toggle('active', role === 'guard');
  document.getElementById('authRoleAdminBtn').classList.toggle('active', role === 'admin');
  document.getElementById('authRoleControllerBtn').classList.toggle('active', role === 'controller');
  document.getElementById('authInviteWrap').style.display = (authMode === 'signup' && role === 'admin') ? 'block' : 'none';
  // Guards and controllers don't enter a code at sign-up — the confirmation email has to go out
  // before any code could be checked anyway, so it's collected once, for real, right after sign-in.
  document.getElementById('authJoinLaterNote').style.display = (authMode === 'signup' && role !== 'admin') ? 'block' : 'none';
  if (role !== 'admin') document.getElementById('authInviteCode').value = '';
}

// Two ways to sign up as an admin: redeem a code from an existing company,
// or — for the very first person at a brand-new client — create the company
// itself and become its first admin automatically.
let authCreatingOrg = false;
function setAuthAdminMode(creatingOrg){
  authCreatingOrg = creatingOrg;
  document.getElementById('authInviteCodeSub').style.display = creatingOrg ? 'none' : 'block';
  document.getElementById('authCreateOrgSub').style.display = creatingOrg ? 'block' : 'none';
  document.getElementById('authAdminModeToggle').textContent = creatingOrg
    ? 'Joining an existing company instead? Use an invite code'
    : 'First admin? Create your company instead';
  if (creatingOrg) document.getElementById('authInviteCode').value = '';
  else document.getElementById('authOrgName').value = '';
}
document.getElementById('authAdminModeToggle').addEventListener('click', e => {
  e.preventDefault();
  setAuthAdminMode(!authCreatingOrg);
});

function setAuthMode(mode){
  authMode = mode;
  document.getElementById('authFullNameWrap').style.display = mode === 'signup' ? 'block' : 'none';
  document.getElementById('authRoleWrap').style.display = mode === 'signup' ? 'block' : 'none';
  setAuthAdminMode(false);
  setAuthSignupRole('guard');
  document.getElementById('authSubmitBtn').textContent = mode === 'signup' ? 'Create account' : 'Sign in';
  document.getElementById('authModeToggle').textContent = mode === 'signup' ? 'Already have an account? Sign in' : 'Need an account? Sign up';
  document.getElementById('authError').style.display = 'none';
}

document.getElementById('authModeToggle').addEventListener('click', e => {
  e.preventDefault();
  setAuthMode(authMode === 'signin' ? 'signup' : 'signin');
});

document.getElementById('authRoleGuardBtn').addEventListener('click', () => setAuthSignupRole('guard'));
document.getElementById('authRoleAdminBtn').addEventListener('click', () => setAuthSignupRole('admin'));
document.getElementById('authRoleControllerBtn').addEventListener('click', () => setAuthSignupRole('controller'));

// ---- Bot protection (Cloudflare Turnstile) ----
// Supabase can require a Cloudflare Turnstile token on sign-in and sign-up. The check normally runs
// invisibly (it only shows itself if Cloudflare wants a tap). A token works once, so the widget is
// reset after every attempt. If the check cannot load (no signal, blocked), the sign-in is not held up:
// it goes ahead without a token and Supabase decides - it only insists once CAPTCHA is switched on there.
const TURNSTILE_SITE_KEY = '0x4AAAAAAGWjj5iXPq-AVru9';   // public key; the secret key lives only in Supabase
let captchaWidgetId = null, captchaToken = null, captchaSetupTries = 0;
function setupCaptcha(){
  if (captchaWidgetId !== null) return;
  if (!window.turnstile){
    if (captchaSetupTries++ < 60) setTimeout(setupCaptcha, 300);     // the Cloudflare script loads asynchronously
    return;
  }
  const host = document.getElementById('authCaptcha');
  if (!host) return;
  captchaWidgetId = window.turnstile.render(host, {
    sitekey: TURNSTILE_SITE_KEY, theme: 'dark', appearance: 'interaction-only',
    callback: t => { captchaToken = t; },
    'expired-callback': () => { captchaToken = null; },
    'error-callback': () => { captchaToken = null; }
  });
}
async function getCaptchaToken(){
  setupCaptcha();
  const start = Date.now();
  while (!captchaToken){
    const waited = Date.now() - start;
    if (waited > (window.turnstile ? 10000 : 3000)) break;           // don't hold the sign-in up if the check is unavailable
    await new Promise(res => setTimeout(res, 150));
  }
  return captchaToken;
}
function resetCaptcha(){
  captchaToken = null;
  if (window.turnstile && captchaWidgetId !== null){ try{ window.turnstile.reset(captchaWidgetId); }catch(e){} }
}
setupCaptcha();

document.getElementById('authSubmitBtn').addEventListener('click', async () => {
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPassword').value;
  const errEl = document.getElementById('authError');
  errEl.style.display = 'none';

  const fields = [
    { id: 'authEmail', test: !!email, message: 'Email is required.' },
    { id: 'authPassword', test: !!password, message: 'Password is required.' }
  ];
  if (authMode === 'signup'){
    const phoneRaw = document.getElementById('authPhone').value;
    fields.push({
      id: 'authPhone',
      test: !!phoneRaw.trim() && isValidPhone(phoneRaw),
      message: phoneRaw.trim() ? 'Enter a valid phone number (at least 9 digits).' : 'A phone number is required so admins and controllers can reach you.'
    });
    if (authSignupRole === 'admin' && !authCreatingOrg){
      fields.push({ id: 'authInviteCode', test: !!document.getElementById('authInviteCode').value.trim(), message: 'An admin invite code is required to sign up as an admin.' });
    }
    if (authSignupRole === 'admin' && authCreatingOrg){
      fields.push({ id: 'authOrgName', test: !!document.getElementById('authOrgName').value.trim(), message: 'A company name is required to create your company.' });
    }
  }
  const formOk = validateFields(fields);
  if (!formOk){
    errEl.textContent = 'Please fix the highlighted field' + (fields.filter(f => !f.test).length > 1 ? 's' : '') + ' below.';
    errEl.style.color = 'var(--danger)';
    errEl.style.display = 'block';
    return;
  }
  const btn = document.getElementById('authSubmitBtn');
  btn.disabled = true;
  try{
    const captchaTokenNow = await getCaptchaToken();
    if (authMode === 'signup'){
      const fullName = document.getElementById('authFullName').value.trim();
      const phone = document.getElementById('authPhone').value.trim();
      const wantsAdmin = authSignupRole === 'admin';
      const inviteCode = document.getElementById('authInviteCode').value.trim();
      const orgName = document.getElementById('authOrgName').value.trim();
      const creatingCompany = wantsAdmin && authCreatingOrg;
      const { data, error } = await sb.auth.signUp({ email, password, options: {
        captchaToken: captchaTokenNow || undefined,
        emailRedirectTo: welcomeRedirectUrl(),
        data: { full_name: fullName, phone, signup_role: authSignupRole, org_name: creatingCompany ? orgName : undefined }
      } });
      if (error) throw error;

      if (data.session){
        // Belt-and-suspenders: write phone straight to the profile row too, in case
        // the account-creation trigger only reads full_name from signup metadata.
        await sb.from('profiles').update({ phone }).eq('id', data.session.user.id);
      }

      if (wantsAdmin && authCreatingOrg && data.session){
        const { data: newOrgId, error: orgErr } = await sb.rpc('create_organization', { p_org_name: orgName });
        if (orgErr || !newOrgId){
          showToast('Signed up as guard', 'Could not create the company — your account was created with guard access instead.', 'warn');
        } else {
          showToast('Company created', "You're the first admin — invite your team from Admin invites.", 'success');
        }
      } else if (wantsAdmin && data.session){
        const { data: claimed, error: claimErr } = await sb.rpc('claim_admin', { p_code: inviteCode });
        if (claimErr || !claimed){
          showToast('Signed up as guard', 'That invite code was invalid or already used — your account was created with guard access instead.', 'warn');
        } else {
          showToast('Admin access granted', '', 'success');
        }
      }
      // Controllers and guards don't redeem a code here at all - the confirmation email has to
      // go out first regardless, so there is no session yet to check a code against even when
      // one is typed. They join their company for real, with a genuine signed-in session, right
      // after they confirm and sign in (see the "Join your company" screen).
      if (!data.session){
        // Email confirmation is on, so there is no login yet and the company cannot be created yet.
        // Remember the company name; it is created automatically at the first sign-in on this device.
        if (wantsAdmin && authCreatingOrg) savePendingCompany(email, orgName);
        errEl.textContent = wantsAdmin && authCreatingOrg
          ? `Account created — tap the confirmation link in your email. "${orgName}" is set up when you confirm, then you can sign in.`
          : wantsAdmin
          ? 'Account created — check your email to confirm it, then sign in and use "Claim admin access" with your invite code.'
          : 'Account created — check your email to confirm it, then sign in and join your company from there.';
        errEl.style.color = 'var(--text)';
        errEl.style.display = 'block';
        setAuthMode('signin');
      }
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password, options: { captchaToken: captchaTokenNow || undefined } });
      if (error) throw error;
    }
  } catch(err){
    errEl.textContent = /captcha/i.test(err.message || '')
      ? 'The security check did not complete. Check your connection, wait a moment and try again.'
      : err.message;
    errEl.style.color = 'var(--danger)';
    errEl.style.display = 'block';
  } finally {
    resetCaptcha();            // a token only works once: get a fresh one for the next attempt
    btn.disabled = false;
  }
});

document.getElementById('signOutBtn').addEventListener('click', async () => {
  // A guard phone is often shared between teammates (one logged-in session, several guards
  // clocking in against it by face) — signing out takes the whole device down until someone
  // signs back in with real credentials, so this always asks first for a guard specifically.
  if (profile && profile.role === 'guard'){
    if (!confirm('Sign out? If this phone is shared with teammates, they won\u2019t be able to clock in until someone signs back in.')) return;
  }
  if (notificationInterval){ clearInterval(notificationInterval); notificationInterval = null; }
  if (notifSweepInterval){ clearInterval(notifSweepInterval); notifSweepInterval = null; }
  if (alertPollInterval){ clearInterval(alertPollInterval); alertPollInterval = null; }
  await sb.auth.signOut();
});

let claimAdminCreatingOrg = false;
function setClaimAdminMode(creatingOrg){
  claimAdminCreatingOrg = creatingOrg;
  document.getElementById('claimAdminCodeSub').style.display = creatingOrg ? 'none' : 'block';
  document.getElementById('claimAdminCreateOrgSub').style.display = creatingOrg ? 'block' : 'none';
  document.getElementById('claimAdminModeToggle').textContent = creatingOrg
    ? 'Joining an existing company instead? Use an invite code'
    : 'First admin? Create your company instead';
}
document.getElementById('claimAdminModeToggle').addEventListener('click', e => {
  e.preventDefault();
  setClaimAdminMode(!claimAdminCreatingOrg);
});

document.getElementById('claimAdminBtn').addEventListener('click', () => {
  document.getElementById('claimAdminError').style.display = 'none';
  document.getElementById('claimAdminCode').value = '';
  document.getElementById('claimAdminOrgName').value = '';
  setClaimAdminMode(false);
  document.getElementById('claimAdminModalBg').classList.add('show');
});

document.getElementById('claimAdminSubmitBtn').addEventListener('click', async () => {
  const errEl = document.getElementById('claimAdminError');
  errEl.style.display = 'none';
  const btn = document.getElementById('claimAdminSubmitBtn');
  if (claimAdminCreatingOrg){
    const orgName = document.getElementById('claimAdminOrgName').value.trim();
    if (!orgName){
      errEl.textContent = 'Enter a company name.';
      errEl.style.display = 'block';
      return;
    }
    btn.disabled = true;
    try{
      const { data: newOrgId, error } = await sb.rpc('create_organization', { p_org_name: orgName });
      if (error || !newOrgId){
        errEl.textContent = "Couldn't create the company — your account may already belong to one.";
        errEl.style.display = 'block';
        return;
      }
      document.getElementById('claimAdminModalBg').classList.remove('show');
      showToast('Company created', "You're the first admin — invite your team from Admin invites.", 'success');
      await loadProfileAndApp();
    } catch(err){
      errEl.textContent = err.message;
      errEl.style.display = 'block';
    } finally {
      btn.disabled = false;
    }
    return;
  }
  const code = document.getElementById('claimAdminCode').value.trim();
  if (!code){
    errEl.textContent = 'Enter an invite code.';
    errEl.style.display = 'block';
    return;
  }
  btn.disabled = true;
  try{
    const { data: claimed, error } = await sb.rpc('claim_admin', { p_code: code });
    if (error || !claimed){
      errEl.textContent = 'That invite code is invalid or already used.';
      errEl.style.display = 'block';
      return;
    }
    document.getElementById('claimAdminModalBg').classList.remove('show');
    showToast('Admin access granted', '', 'success');
    await loadProfileAndApp();
  } catch(err){
    errEl.textContent = err.message;
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('claimControllerBtn').addEventListener('click', () => {
  document.getElementById('claimControllerError').style.display = 'none';
  document.getElementById('claimControllerCode').value = '';
  document.getElementById('claimControllerModalBg').classList.add('show');
});
document.getElementById('claimControllerCancelBtn').addEventListener('click', () => {
  document.getElementById('claimControllerModalBg').classList.remove('show');
});

// One place that redeems a controller code, used by both the popup and the "Join your company"
// screen, so they can never behave differently. It runs with a real signed-in session, which is
// the whole point of asking for the code here instead of at sign-up.
async function submitControllerClaim(rawCode, errEl, btn, afterSuccess){
  const code = String(rawCode || '').trim();
  errEl.style.display = 'none';
  if (!code){
    errEl.textContent = 'Enter the controller code from your admin.';
    errEl.style.display = 'block';
    return;
  }
  btn.disabled = true;
  try{
    const { data: claimed, error } = await sb.rpc('claim_controller', { p_code: code });
    if (error || !claimed){
      errEl.textContent = 'That controller code is invalid or already used. Check it with your admin.';
      errEl.style.display = 'block';
      return;
    }
    if (afterSuccess) afterSuccess();
    showToast('Controller access granted', 'Welcome aboard.', 'success');
    await loadProfileAndApp();
  } catch(err){
    errEl.textContent = err.message;
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
  }
}

document.getElementById('claimControllerSubmitBtn').addEventListener('click', () => {
  submitControllerClaim(
    document.getElementById('claimControllerCode').value,
    document.getElementById('claimControllerError'),
    document.getElementById('claimControllerSubmitBtn'),
    () => document.getElementById('claimControllerModalBg').classList.remove('show')
  );
});

// The "Join your company" screen (shown to anyone signed in with no site yet): the controller
// code goes straight in here, no popup needed.
function submitGateControllerClaim(){
  submitControllerClaim(
    document.getElementById('guardControllerCode').value,
    document.getElementById('guardControllerError'),
    document.getElementById('guardClaimControllerBtn'),
    () => { document.getElementById('guardControllerCode').value = ''; }
  );
}
document.getElementById('guardClaimControllerBtn').addEventListener('click', submitGateControllerClaim);
document.getElementById('guardControllerCode').addEventListener('keydown', e => { if (e.key === 'Enter') submitGateControllerClaim(); });

function openJoinSiteModal(){
  document.getElementById('joinSiteError').style.display = 'none';
  document.getElementById('joinSiteCode').value = '';
  document.getElementById('joinSiteModalBg').classList.add('show');
}

document.getElementById('joinSiteBtn').addEventListener('click', openJoinSiteModal);
document.getElementById('guardJoinSiteBtn').addEventListener('click', openJoinSiteModal);
document.getElementById('joinSiteCancelBtn').addEventListener('click', () => {
  document.getElementById('joinSiteModalBg').classList.remove('show');
});

document.getElementById('joinSiteSubmitBtn').addEventListener('click', async () => {
  const code = document.getElementById('joinSiteCode').value.trim();
  const errEl = document.getElementById('joinSiteError');
  errEl.style.display = 'none';
  if (!code){
    errEl.textContent = 'Enter a site code.';
    errEl.style.display = 'block';
    return;
  }
  const btn = document.getElementById('joinSiteSubmitBtn');
  btn.disabled = true;
  try{
    const { data: res, error } = await sb.rpc('request_join_site', { p_site_code: code });
    if (error){
      errEl.textContent = 'Could not send your request. Check your connection and try again.';
      errEl.style.display = 'block';
      return;
    }
    if (!res || res.status !== 'pending'){
      const reasons = {
        invalid_code: 'That site code is not valid. Check it with your admin.',
        not_eligible: 'This account already belongs to a site, or cannot join one.',
        too_many: 'Too many requests. Please wait a while and try again.'
      };
      errEl.textContent = reasons[res && res.reason] || 'That site code is not valid, or this account cannot join a site.';
      errEl.style.display = 'block';
      return;
    }
    document.getElementById('joinSiteModalBg').classList.remove('show');
    showToast('Request sent', 'An admin or controller will review it. You will get access once it is approved.', 'success');
    await refreshJoinRequestState();
  } catch(err){
    errEl.textContent = err.message;
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
  }
});

// ---- Site join approval: what a guard without a site sees ----
// A guard who entered a site code has a PENDING request until an admin or controller decides.
// While pending we check every few seconds (and whenever the app comes back to the screen), and the
// moment it is approved we reload so the site opens by itself.
let myJoinRequest = null, joinPollTimer = null;
function stopJoinPolling(){ if (joinPollTimer){ clearInterval(joinPollTimer); joinPollTimer = null; } }
function startJoinPolling(){
  if (joinPollTimer) return;
  joinPollTimer = setInterval(() => { if (!document.hidden) refreshJoinRequestState(); }, 8000);
}
function renderJoinGate(){
  const pending = !!(myJoinRequest && myJoinRequest.status === 'pending');
  const declined = !!(myJoinRequest && myJoinRequest.status === 'declined');
  const set = (id, show) => { const el = document.getElementById(id); if (el) el.style.display = show ? (id === 'guardJoinOptions' ? '' : 'block') : 'none'; };
  set('guardJoinPending', pending);
  set('guardJoinDeclined', declined);
  set('guardJoinOptions', !pending);
  const siteName = myJoinRequest ? myJoinRequest.site_name : '';
  const pt = document.getElementById('guardJoinPendingText');
  if (pt) pt.textContent = pending ? `Your request to join ${siteName} has been sent.` : '';
  const dt = document.getElementById('guardJoinDeclinedText');
  if (dt) dt.textContent = declined ? `Your request to join ${siteName} was declined.` : '';
  if (pending) startJoinPolling(); else stopJoinPolling();
}
async function refreshJoinRequestState(){
  if (!profile || profile.role !== 'guard' || guardSiteId || !session || session.offline){ stopJoinPolling(); return; }
  if (offlineMode || navigator.onLine === false) return;
  try{
    const { data, error } = await sb.from('site_join_requests').select('*').eq('guard_id', session.user.id)
      .order('requested_at', { ascending: false }).limit(1);
    if (error) return;
    myJoinRequest = (data && data[0]) || null;
    if (myJoinRequest && myJoinRequest.status === 'approved'){
      // Only act if the profile really has a site now (not, say, a guard who was later removed from one).
      const { data: fresh } = await sb.from('profiles').select('site_id').eq('id', session.user.id).single();
      if (fresh && fresh.site_id){
        stopJoinPolling();
        showToast('Approved', `You now have access to ${myJoinRequest.site_name}.`, 'success');
        await loadProfileAndApp();
        return;
      }
    }
    renderJoinGate();
  }catch(e){ console.warn('join request check', e); }
}
document.getElementById('guardJoinCancelBtn').addEventListener('click', async () => {
  const btn = document.getElementById('guardJoinCancelBtn');
  btn.disabled = true;
  try{
    const { error } = await sb.rpc('cancel_join_request');
    if (error){ showToast('Could not cancel', error.message, 'danger'); return; }
    await refreshJoinRequestState();
  } finally { btn.disabled = false; }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && myJoinRequest && myJoinRequest.status === 'pending') refreshJoinRequestState(); });

async function loadProfileAndApp(){
  let prof = null, error = null;
  if (session.offline){
    prof = await offlineCachedProfile();
    if (!prof){ showAuthGate('No connection, and this phone has no saved data for you yet. Sign in once with a connection.'); return; }
  } else {
    const r = await withTimeout(sb.from('profiles').select('*').eq('id', session.user.id).single(), 12000);
    prof = r.data; error = r.error;
    if ((error || !prof) && OFFLINE_ENABLED && isNetworkFailure(error)){
      prof = await offlineCachedProfile();
      if (prof){ offlineMode = true; serverReachable = false; }
    }
  }
  if (!prof){
    showAuthGate('Could not load your profile — try signing in again.');
    return;
  }
  profile = prof;
  if (!offlineMode) offlineSnapSavedAt = Date.now();

  // A first admin who had to confirm their email before signing in: create the company they asked for now.
  const pendingCo = readPendingCompany();
  if (pendingCo && !profile.org_id && !session.offline && session.user.email && pendingCo.email === session.user.email.toLowerCase()){
    clearPendingCompany();
    const { data: newOrgId, error: coErr } = await sb.rpc('create_organization', { p_org_name: pendingCo.orgName });
    if (!coErr){
      // newOrgId is empty when the company already exists (created a moment ago from another tab) - carry on quietly.
      const { data: fresh } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
      if (fresh) profile = fresh;
      if (newOrgId) showToast('Company created', `${pendingCo.orgName} is set up and you are its first admin. Invite your team from Admin invites.`, 'success');
    } else {
      showToast('Could not create the company', 'Tap "Have an admin code?" then "Create your company instead".', 'warn');
    }
  }
  guardSiteId = profile.site_id || null;

  document.getElementById('authGate').classList.remove('show');
  document.getElementById('userBadge').style.display = 'flex';
  document.getElementById('userBadgeText').innerHTML =
    `${escapeHtmlForPrint(profile.full_name || session.user.email)} <span class="role-pill">${escapeHtmlForPrint(profile.role)}</span>`;

  const guardTabBtn = document.getElementById('guardTabBtn');
  const adminTabBtn = document.getElementById('adminTabBtn2');
  const controllerTabBtn = document.getElementById('controllerTabBtn');
  const claimAdminBtn = document.getElementById('claimAdminBtn');
  const claimControllerBtn = document.getElementById('claimControllerBtn');
  const joinSiteBtn = document.getElementById('joinSiteBtn');
  const signOutBtn = document.getElementById('signOutBtn');

  if (profile.role === 'admin'){
    guardTabBtn.style.display = '';
    adminTabBtn.style.display = '';
    controllerTabBtn.style.display = 'none';
    claimAdminBtn.style.display = 'none';
    claimControllerBtn.style.display = 'none';
    joinSiteBtn.style.display = 'none';
    signOutBtn.style.display = '';
  } else if (profile.role === 'controller'){
    guardTabBtn.style.display = 'none';
    adminTabBtn.style.display = 'none';
    controllerTabBtn.style.display = '';
    claimAdminBtn.style.display = 'none';
    claimControllerBtn.style.display = 'none';
    joinSiteBtn.style.display = 'none';
    signOutBtn.style.display = '';
    controllerTabBtn.click();
  } else {
    guardTabBtn.style.display = '';
    adminTabBtn.style.display = 'none';
    controllerTabBtn.style.display = 'none';
    // No self-service admin claim code for guards. Someone with no site yet might actually
    // be a controller whose code never got redeemed, so that one stays available until
    // they've joined somewhere (the same "Join your company" screen offers it too, more
    // prominently).
    claimAdminBtn.style.display = 'none';
    claimControllerBtn.style.display = guardSiteId ? 'none' : '';
    joinSiteBtn.style.display = guardSiteId ? 'none' : '';
    signOutBtn.style.display = 'none'; // revealed by loadGuardSignOutAccess() below once the org's setting is confirmed
    guardTabBtn.click();
  }

  const hasSite = profile.role !== 'guard' || !!guardSiteId;
  document.getElementById('guardNoSiteGate').style.display = hasSite ? 'none' : 'block';
  document.getElementById('guardMainContent').style.display = hasSite ? '' : 'none';   // '' lets the stylesheet decide (flex on a guard's phone)
  if (profile.role === 'guard' && !hasSite) refreshJoinRequestState(); else { myJoinRequest = null; stopJoinPolling(); }

  // Platform tab is separate from the role switch above — it's not a
  // client-facing role at all, just a hidden extra flag on top of whatever
  // role this account already has within its own org.
  const platformTabBtn = document.getElementById('platformTabBtn');
  try{
    const { data: isPlatformAdmin } = offlineMode ? { data: false } : await withTimeout(sb.rpc('is_platform_admin'), 8000);
    platformTabBtn.style.display = isPlatformAdmin ? '' : 'none';
  } catch(e){
    platformTabBtn.style.display = 'none';
  }

  await loadAllData();
  renderAll();
  subscribeRealtime();
  startDataAutoRefresh();
  loadCompanyName();
  auditSignIn();
  loadControllerAuditAccess();
  loadGuardSignOutAccess();
  // Push notifications: only on the real Android app, and only once per page load
  if (!session.offline && typeof setupPush === 'function' && !window.__pushStarted){
    window.__pushStarted = true;
    setupPush(async (token) => {
      const { error } = await sb.from('device_tokens').upsert(
        { user_id: session.user.id, fcm_token: token, platform: 'android' },
        { onConflict: 'fcm_token' }
      );
      if (error) console.error('Could not save push token', error);
    });
  }
  if (!notificationInterval){
    notificationInterval = setInterval(() => {
      checkGuardNotifications();
      renderGuardPatrolCard();
      renderPatrolsAdmin();
    }, 1000);
  }
  if (!notifSweepInterval && (profile.role === 'admin' || profile.role === 'controller')){
    sweepPatrolInstanceNotifications();
    notifSweepInterval = setInterval(() => {
      sweepPatrolInstanceNotifications();
      sweepAutoClearGreens();
      renderNotifications();
      renderLog(); // re-filters to the current shift, in case the shift boundary just passed
      renderCoverageGrid('coverageGridAdmin'); // so Day/Night tiles swap automatically at shift boundaries
      renderCoverageGrid('coverageGridCtrl');
      if (document.getElementById('admin-siteoverview')?.classList.contains('active')) renderSiteOverview('admin');
      if (document.getElementById('ctrl-siteoverview')?.classList.contains('active')) renderSiteOverview('ctrl');
    }, 30000);
  }
  // Fast lane: every 5s raise due alerts and pull in anything new — controllers should
  // never have to refresh to see an alert.
  if (!alertPollInterval && (profile.role === 'admin' || profile.role === 'controller')){
    alertPollInterval = setInterval(pollLiveData, 5000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pollLiveData(); });
    window.addEventListener('online', pollLiveData);
  }
}

function initAuth(){
  sb.auth.getSession().then(async ({ data: { session: s } }) => {
    session = s;
    if (WELCOME_MODE){ showWelcomePage(); return; }
    if (!session && OFFLINE_ENABLED){
      // No valid login token AND no connection: let a guard who has used this phone before carry on from the saved copy.
      const snap = await OFF.get('snapshot');
      if (snap && snap.userId && (navigator.onLine === false || !(await offlinePing()))){
        session = { user: { id: snap.userId, email: snap.email }, offline: true };
        offlineMode = true; serverReachable = false;
      }
    }
    if (session) loadProfileAndApp();
    else showAuthGate();
  });
  sb.auth.onAuthStateChange((event, s2) => {
    if (s2 || !(session && session.offline)) session = s2;
    if (event === 'SIGNED_IN' && s2 && !WELCOME_MODE && (!profile || profile.id !== s2.user.id)) loadProfileAndApp();
    if (event === 'SIGNED_OUT'){
      profile = null;
      // Signing out removes the face data kept on the phone (anything still waiting to be sent is kept).
      Promise.all([OFF.del('snapshot'), OFF.del('faceRoster')]).then(() => window.location.reload(), () => window.location.reload());
    }
  });
}

// ---------------- Whether this company lets controllers see the audit trail ----------------
async function loadControllerAuditAccess(){
  const navBtn = document.getElementById('ctrlAuditNavBtn');
  if (!profile || !profile.org_id || profile.role !== 'controller'){ if (navBtn) navBtn.style.display = 'none'; return; }
  if (offlineKnownDown()) return;
  const r = await withTimeout(sb.from('organizations').select('controller_audit_access').eq('id', profile.org_id).single(), 8000);
  controllerAuditAccess = !!(r.data && r.data.controller_audit_access);
  if (navBtn) navBtn.style.display = controllerAuditAccess ? '' : 'none';
}

// ---------------- Whether this company lets guards sign out of a shared/kiosk device ----------------
let guardSignOutEnabled = true;
async function loadGuardSignOutAccess(){
  if (!profile || profile.role !== 'guard') return; // admins/controllers always keep the button; only guards are gated
  const signOutBtn = document.getElementById('signOutBtn');
  if (!profile.org_id) return;
  if (offlineKnownDown()) return;
  const r = await withTimeout(sb.from('organizations').select('guard_sign_out_enabled').eq('id', profile.org_id).single(), 8000);
  // A failed or ambiguous fetch defaults to showing the button rather than hiding it — a
  // network hiccup shouldn't silently trap someone who has a real reason to sign out.
  guardSignOutEnabled = r.data ? r.data.guard_sign_out_enabled !== false : true;
  if (signOutBtn) signOutBtn.style.display = guardSignOutEnabled ? '' : 'none';
}

// ---------------- Company name shown next to the logo ----------------
let companyName = '';
async function loadCompanyName(){
  const el = document.getElementById('ghCompany');
  if (!el) return;
  if (!profile || !profile.org_id){ el.hidden = true; el.textContent = ''; return; }
  if (!offlineKnownDown()){
    const r = await withTimeout(sb.from('organizations').select('name').eq('id', profile.org_id).single(), 8000);
    if (r.data && r.data.name){ companyName = r.data.name; offlineSnapshotSoon(); }
  }
  el.textContent = companyName;
  el.title = companyName;
  el.hidden = !companyName;
}

// ---------------- Realtime ----------------
let realtimeChannel = null;
let notificationsChannel = null;
// ---- Keeping patrol data fresh ----
// Reloads everything a schedule change can touch, redraws, and refreshes the copy saved for offline use.
// Runs from the Refresh button, from live change notices, when the app comes back to the screen,
// when signal returns, and on a slow timer as a safety net.
let configChannel = null, configRefreshTimer = null, dataRefreshing = false, lastDataRefresh = Date.now(), dataAutoRefreshStarted = false;
function dataSignature(){ return JSON.stringify([sites, checkpoints, routes, schedules, siteShifts, attendance, absences]); }
function appBusy(){ return !!document.querySelector('.qr-modal-bg.show') || (typeof faceStream !== 'undefined' && !!faceStream); }
async function refreshAppData(opts){
  const manual = !!(opts && opts.manual);
  if (!profile || dataRefreshing) return false;
  if (offlineMode || navigator.onLine === false){
    if (manual) showToast('You are offline', 'Showing the last saved schedule.', 'warn');
    return false;
  }
  if (!manual && appBusy()){                               // don't redraw under someone mid-action: try again shortly
    setTimeout(() => refreshAppData(opts), 5000);
    return false;
  }
  dataRefreshing = true;
  const btn = document.getElementById('refreshAppBtn');
  if (btn){ btn.disabled = true; btn.classList.add('spinning'); }
  const before = dataSignature();
  try{
    await loadSites();
    await loadCheckpoints();
    await loadRoutes();
    await loadSchedules();
    await loadSiteShifts();
    await loadAttendanceRecent();
    await loadAbsencesRecent();
    if (profile.role === 'admin' || profile.role === 'controller') await loadLeaveRecords();
    const changed = dataSignature() !== before;
    lastDataRefresh = Date.now();
    if (changed){
      renderAll();
      if (typeof renderGuardPatrolCard === 'function') renderGuardPatrolCard();
      if (typeof offlineSnapshotSoon === 'function') offlineSnapshotSoon();   // keep the offline copy current too
      showToast('Updated', 'The latest patrol schedule is now showing.', 'success');
    } else if (manual){
      showToast('Up to date', 'Nothing has changed.', 'success');
    }
    return changed;
  }catch(e){
    console.warn('refresh', e);
    if (manual) showToast('Could not refresh', 'Check your connection and try again.', 'danger');
    return false;
  } finally {
    dataRefreshing = false;
    if (btn){ btn.disabled = false; btn.classList.remove('spinning'); }
  }
}
function scheduleConfigRefresh(){
  clearTimeout(configRefreshTimer);
  configRefreshTimer = setTimeout(() => refreshAppData(), 1500);   // several saves in a row become one reload
}
function startDataAutoRefresh(){
  if (dataAutoRefreshStarted) return;
  dataAutoRefreshStarted = true;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastDataRefresh > 20000) refreshAppData();
  });
  window.addEventListener('online', () => refreshAppData());
  setInterval(() => { if (!document.hidden && Date.now() - lastDataRefresh > 90000) refreshAppData(); }, 30000);
  const btn = document.getElementById('refreshAppBtn');
  if (btn) btn.addEventListener('click', () => refreshAppData({ manual: true }));
}

function subscribeRealtime(){
  if (realtimeChannel){ sb.removeChannel(realtimeChannel); realtimeChannel = null; }
  // Guards only subscribe to their own site(s) — otherwise every scan anywhere would be
  // pushed to (and permission-checked for) every phone on the estate.
  const scanFeed = { event: 'INSERT', schema: 'public', table: 'scans' };
  const scopeIds = scanScopeSiteIds();
  let listenToScans = true;
  if (scopeIds){
    if (!scopeIds.length) listenToScans = false;
    else scanFeed.filter = scopeIds.length === 1 ? `site_id=eq.${scopeIds[0]}` : `site_id=in.(${scopeIds.join(',')})`;
  }
  realtimeChannel = sb.channel('scans-live')
    .on('postgres_changes', scanFeed, payload => {
      if (!listenToScans) return;
      const record = rowToScan(payload.new);
      if (!scans.some(s => s.id === record.id)){
        scans.push(record);
        scans.sort((a,b) => a.timestamp - b.timestamp);
        renderStats();
        renderLog();
        renderGuardPatrolCard();
        renderPatrolsAdmin();
      }
    })
    .subscribe();

  // Patrol set-up (schedules, routes, checkpoints, shifts, sites): when an admin saves a change, every phone
  // and screen hears about it within a second or two and reloads - nobody has to press Refresh.
  if (configChannel){ sb.removeChannel(configChannel); configChannel = null; }
  if (profile && (profile.role !== 'guard' || guardSiteId)){
    configChannel = sb.channel('config-live');
    ['schedules', 'routes', 'checkpoints', 'site_shifts', 'sites'].forEach(table => {
      configChannel.on('postgres_changes', { event: '*', schema: 'public', table }, scheduleConfigRefresh);
    });
    configChannel.subscribe();
  }

  if (notificationsChannel){ sb.removeChannel(notificationsChannel); notificationsChannel = null; }
  if (profile && (profile.role === 'admin' || profile.role === 'controller')){
    notificationsChannel = sb.channel('notifications-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'patrol_notifications' }, payload => {
        // A panic alert rings the dashboard the instant it arrives, before
        // even waiting on the reload below — this is the one alert type
        // that must not depend on someone happening to be looking at the
        // screen right when it comes in.
        if (payload.eventType === 'INSERT' && payload.new && payload.new.kind === 'panic' && !seenNotifIds.has(payload.new.id)){
          seenNotifIds.add(payload.new.id);
          SOUND.panic();
          showToast('Panic alert', payload.new.title + (sitePhoneOf(payload.new.site_id) ? ' · Site phone ' + cleanPhone(sitePhoneOf(payload.new.site_id)) : ''), 'danger');
        }
        scheduleNotifReload();
      })
      .subscribe(status => { notifChannelStatus = status; });
  }
}

