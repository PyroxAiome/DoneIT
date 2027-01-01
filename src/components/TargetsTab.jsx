import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Target, Plus, ChevronLeft, ChevronRight, Lock, Search, Edit2, Trash2,
  X, Copy, CheckCircle2, AlertTriangle, Loader2, Eye, Users, ArrowLeft, Bell,
  ShieldCheck, MessageSquare, Calendar
} from 'lucide-react';
import { api } from '../lib/api';

const STATUS_META = {
  pending: { label: 'Pending', cls: 'bg-gray-100 text-gray-600 border-gray-200' },
  in_progress: { label: 'In Progress', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  achieved: { label: 'Achieved', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  partial: { label: 'Partial', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  missed: { label: 'Missed', cls: 'bg-red-50 text-red-700 border-red-200' }
};

const getPctMeta = (pct) => {
  if (pct === null || pct === undefined || isNaN(pct)) {
    return { cls: 'bg-gray-100 text-gray-500 border-gray-200', bar: 'bg-gray-200', width: 0 };
  }
  const n = Number(pct);
  const width = Math.max(4, Math.min(100, Math.round(n)));
  if (n >= 100) return { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', bar: 'bg-emerald-500', width };
  if (n >= 70) return { cls: 'bg-blue-50 text-blue-700 border-blue-200', bar: 'bg-blue-500', width };
  if (n >= 50) return { cls: 'bg-amber-50 text-amber-800 border-amber-200', bar: 'bg-amber-500', width };
  return { cls: 'bg-red-50 text-red-700 border-red-200', bar: 'bg-red-500', width };
};

const getCurrentMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const shiftMonth = (monthStr, delta) => {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const formatMonth = (monthStr) => {
  if (!monthStr || !/^\d{4}-\d{2}$/.test(monthStr)) return monthStr;
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
};

const formatTimestamp = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
};

const formatRole = (role) =>
  role ? role.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Employee';

const calcRowSummary = (targets = []) => {
  if (!targets || targets.length === 0) {
    return { count: 0, totalWeight: 0, weightedPct: null, achievedCount: 0, missedCount: 0 };
  }
  let weightedSum = 0;
  let totalWeight = 0;
  let achievedCount = 0;
  let missedCount = 0;
  for (const t of targets) {
    const tv = Number(t.target_value) || 0;
    const av = Number(t.actual_value) || 0;
    const pct = tv > 0 ? Math.max(0, (av / tv) * 100) : 0;
    const w = Math.max(0, Number(t.weightage) || 0);
    weightedSum += Math.min(100, pct) * w;
    totalWeight += w;
    if (pct >= 100 || t.status === 'achieved') achievedCount++;
    if (t.status === 'missed') missedCount++;
  }
  const weightedPct = totalWeight > 0
    ? Math.round((weightedSum / totalWeight) * 10) / 10
    : Math.round((targets.reduce((s, t) => {
        const tv = Number(t.target_value) || 0;
        return s + Math.min(100, tv > 0 ? ((Number(t.actual_value) || 0) / tv) * 100 : 0);
      }, 0) / targets.length) * 10) / 10;
  return { count: targets.length, totalWeight, weightedPct, achievedCount, missedCount };
};

const recomputeTeamSummary = (rows, prevSummary = {}) => {
  const withTargets = rows.filter(r => r.summary.count > 0);
  const teamAvgPct = withTargets.length > 0
    ? Math.round((withTargets.reduce((s, r) => s + (r.summary.weightedPct || 0), 0) / withTargets.length) * 10) / 10
    : null;
  const totalTargets = rows.reduce((s, r) => s + r.summary.count, 0);
  const totalAchieved = rows.reduce((s, r) => s + r.summary.achievedCount, 0);
  const below70Count = withTargets.filter(r => (r.summary.weightedPct ?? 0) < 70).length;
  return {
    ...prevSummary,
    totalEmployees: rows.length,
    employeesWithTargets: withTargets.length,
    teamAvgPct,
    totalTargets,
    totalAchieved,
    below70Count
  };
};

// Reusable Work-tab-style Target Card
function TargetCard({ target, canEdit, canDelete, onOpen, onEdit, onDelete }) {
  const st = STATUS_META[target.status] || STATUS_META.pending;
  const tm = getPctMeta(target.achievement_pct);

  return (
    <div
      onClick={() => onOpen(target)}
      className="group bg-white rounded-xl border border-gray-200 hover:border-amber-300 hover:shadow-md transition-all cursor-pointer p-4 flex flex-col justify-between gap-3"
    >
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${st.cls}`}>{st.label}</span>
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/70">
              {target.weightage}% wt
            </span>
          </div>
          {(canEdit || canDelete) && (
            <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
              {canEdit && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onEdit(target); }}
                  className="p-1 text-gray-400 hover:text-amber-600 hover:bg-amber-50 rounded cursor-pointer"
                  title="Edit / verify target"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onDelete(target); }}
                  className="p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                  title="Delete target"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        <div>
          <h4 className="text-sm font-semibold text-gray-900 line-clamp-2 group-hover:text-amber-800 transition-colors leading-snug">
            {target.title}
          </h4>
          {target.description && (
            <p className="text-xs text-gray-500 line-clamp-2 mt-1 leading-relaxed">{target.description}</p>
          )}
        </div>
      </div>

      <div className="space-y-2 pt-2 border-t border-gray-100">
        <div className="flex items-center justify-between text-xs gap-2">
          <span className="text-gray-600 font-medium">
            {target.actual_value} / {target.target_value} {target.unit}
          </span>
          <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${tm.cls}`}>
            {target.achievement_pct}%
          </span>
        </div>
        <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
          <div className={`h-full rounded-full transition-all ${tm.bar}`} style={{ width: `${tm.width}%` }} />
        </div>
        {target.admin_note ? (
          <div className="flex items-center gap-1.5 text-[11px] text-amber-800 truncate">
            <MessageSquare className="w-3 h-3 text-amber-500 shrink-0" />
            <span className="truncate">{target.admin_note}</span>
          </div>
        ) : (
          <div className="text-[10px] text-gray-400 flex items-center justify-between">
            <span>Click for full details</span>
            {target.updated_by_name && <span className="truncate max-w-[120px]">By {target.updated_by_name}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

export default function TargetsTab({ user }) {
  const isAdmin = user?.role === 'admin';
  const isHR = user?.role === 'hr';

  const [month, setMonth] = useState(getCurrentMonth());
  const [scope, setScope] = useState(isAdmin || isHR ? 'team' : 'me');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [selectedEmpId, setSelectedEmpId] = useState(null);

  const [loading, setLoading] = useState(true);
  const [monthLoading, setMonthLoading] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState(null);
  const hasLoadedRef = useRef(false);
  const canViewAllRef = useRef(isAdmin || isHR);

  const [overview, setOverview] = useState(null);
  const [myData, setMyData] = useState(null);
  const [selectedMyMonth, setSelectedMyMonth] = useState('');

  // Target Detail Modal ("Bigger Picture")
  const [detailTarget, setDetailTarget] = useState(null); // { ...target, owner_name?, owner_role? }

  // Admin Create/Edit OR Authorized Verifier Update Modal
  const [showTargetModal, setShowTargetModal] = useState(false);
  const [editingTarget, setEditingTarget] = useState(null);
  const [savingTarget, setSavingTarget] = useState(false);
  const [copying, setCopying] = useState(false);
  const [modalError, setModalError] = useState('');
  const [form, setForm] = useState({
    user_id: '',
    title: '',
    description: '',
    target_value: 100,
    actual_value: 0,
    unit: '%',
    weightage: 100,
    status: 'pending',
    admin_note: '',
    notify: true
  });

  // Delegated Target Verifiers Modal (Admin only)
  const [showVerifiersModal, setShowVerifiersModal] = useState(false);
  const [verifiersList, setVerifiersList] = useState([]);
  const [verifierSearch, setVerifierSearch] = useState('');

  const permissions = overview?.permissions || myData?.permissions || {
    isAdmin,
    isHR,
    canManage: isAdmin,
    canVerify: isAdmin,
    canManageTargets: isAdmin,
    canViewAll: isAdmin || isHR
  };

  const canSwitchScope = !isAdmin && permissions.canViewAll;

  const focusOverrideScopeRef = useRef(false);

  const applyTargetFocus = useCallback((focus) => {
    if (!focus) return;
    if (!isAdmin) {
      focusOverrideScopeRef.current = true;
      setScope('me');
    }
    if (focus.month && /^\d{4}-\d{2}$/.test(focus.month)) {
      setMonth(focus.month);
      setSelectedMyMonth(focus.month);
    }
  }, [isAdmin]);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('doneit_target_focus');
      if (raw) {
        sessionStorage.removeItem('doneit_target_focus');
        applyTargetFocus(JSON.parse(raw));
      }
    } catch {}
    const onFocusEvent = (e) => {
      try { sessionStorage.removeItem('doneit_target_focus'); } catch {}
      applyTargetFocus(e.detail);
    };
    window.addEventListener('focus-target-notification', onFocusEvent);
    return () => window.removeEventListener('focus-target-notification', onFocusEvent);
  }, [applyTargetFocus]);

  const showToast = (type, text) => {
    setBanner({ type, text });
    setTimeout(() => setBanner(prev => (prev?.text === text ? null : prev)), 3500);
  };

  const loadMyTargets = useCallback(async () => {
    try {
      const res = await api.getMyTargets();
      setMyData(res);
      if (res?.history?.length > 0) {
        setSelectedMyMonth(prev => prev || res.history[0].target_month);
      }
      if (res?.permissions?.canViewAll && !isAdmin && !isHR && !focusOverrideScopeRef.current) {
        setScope(prev => (prev === 'me' ? 'team' : prev));
      }
      return res;
    } catch (err) {
      setError(err.message || 'Failed to load your targets');
      return null;
    }
  }, [isAdmin, isHR]);

  const loadOverview = useCallback(async (targetMonth) => {
    try {
      const res = await api.getTargetsOverview(targetMonth);
      setOverview(res);
      return res;
    } catch (err) {
      if (err.message?.includes('Access denied')) {
        setScope('me');
      } else {
        setError(err.message || 'Failed to load team targets');
      }
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    const init = async () => {
      if (!hasLoadedRef.current) setLoading(true);
      else setMonthLoading(true);
      setError('');
      let allowed = canViewAllRef.current;
      if (!hasLoadedRef.current && !isAdmin) {
        const myRes = await loadMyTargets();
        if (!active) return;
        allowed = isAdmin || isHR || !!myRes?.permissions?.canViewAll;
        canViewAllRef.current = allowed;
      }
      if (allowed) {
        await loadOverview(month);
      }
      if (active) {
        hasLoadedRef.current = true;
        setLoading(false);
        setMonthLoading(false);
      }
    };
    init();
    return () => { active = false; };
  }, [isAdmin, isHR, month, loadMyTargets, loadOverview]);

  const openDetailModal = (t, emp = null) => {
    setDetailTarget({
      ...t,
      owner_name: emp?.name || user?.name || '',
      owner_role: emp?.role || user?.role || ''
    });
  };

  const openCreateModal = (userId = '') => {
    setEditingTarget(null);
    setModalError('');
    setForm({
      user_id: userId ? String(userId) : (overview?.rows?.[0]?.user_id ? String(overview.rows[0].user_id) : ''),
      title: '',
      description: '',
      target_value: 100,
      actual_value: 0,
      unit: '%',
      weightage: 100,
      status: 'pending',
      admin_note: '',
      notify: true
    });
    setShowTargetModal(true);
  };

  const openEditModal = (t) => {
    setDetailTarget(null);
    setEditingTarget(t);
    setModalError('');
    setForm({
      user_id: String(t.user_id),
      title: t.title || '',
      description: t.description || '',
      target_value: t.target_value ?? 100,
      actual_value: t.actual_value ?? 0,
      unit: t.unit || '%',
      weightage: t.weightage ?? 100,
      status: t.status || 'pending',
      admin_note: t.admin_note || '',
      notify: false
    });
    setShowTargetModal(true);
  };

  const handleSaveTarget = async (e) => {
    e.preventDefault();
    if (isAdmin && !form.title.trim()) {
      setModalError('Target title is required.');
      return;
    }
    if (!editingTarget && !form.user_id) {
      setModalError('Please select an employee.');
      return;
    }
    setSavingTarget(true);
    setModalError('');
    try {
      if (editingTarget) {
        const payload = isAdmin
          ? {
              title: form.title.trim(),
              description: form.description.trim(),
              target_value: Number(form.target_value),
              actual_value: Number(form.actual_value) || 0,
              unit: form.unit.trim() || '%',
              weightage: Number(form.weightage) || 0,
              status: form.status,
              admin_note: form.admin_note.trim(),
              notify: form.notify
            }
          : {
              // Authorized verifier updates only achieved progress, status, and feedback note
              actual_value: Number(form.actual_value) || 0,
              status: form.status,
              admin_note: form.admin_note.trim(),
              notify: form.notify
            };
        const updated = await api.updateTarget(editingTarget.id, payload);
        setOverview(prev => {
          if (!prev) return prev;
          const nextRows = prev.rows.map(r => {
            if (Number(r.user_id) !== Number(updated.user_id)) return r;
            const nextTargets = r.targets.map(t => (t.id === updated.id ? updated : t));
            return { ...r, targets: nextTargets, summary: calcRowSummary(nextTargets) };
          });
          return { ...prev, rows: nextRows, summary: recomputeTeamSummary(nextRows, prev.summary) };
        });
        showToast('success', form.notify ? 'Target updated and employee notified.' : 'Target updated.');
      } else {
        const created = await api.createTarget({
          user_id: Number(form.user_id),
          target_month: month,
          title: form.title.trim(),
          description: form.description.trim(),
          target_value: Number(form.target_value),
          actual_value: Number(form.actual_value) || 0,
          unit: form.unit.trim() || '%',
          weightage: Number(form.weightage) || 0,
          status: form.status,
          admin_note: form.admin_note.trim(),
          notify: form.notify
        });
        setOverview(prev => {
          if (!prev) return prev;
          const nextRows = prev.rows.map(r => {
            if (Number(r.user_id) !== Number(created.user_id)) return r;
            const nextTargets = [...r.targets, created];
            return { ...r, targets: nextTargets, summary: calcRowSummary(nextTargets) };
          });
          return { ...prev, rows: nextRows, summary: recomputeTeamSummary(nextRows, prev.summary) };
        });
        showToast('success', form.notify ? 'Target added and employee notified.' : 'Target added.');
      }
      setShowTargetModal(false);
    } catch (err) {
      setModalError(err.message || 'Failed to save target');
    } finally {
      setSavingTarget(false);
    }
  };

  const handleDeleteTarget = async (t) => {
    if (!window.confirm(`Delete target "${t.title}"?`)) return;
    try {
      await api.deleteTarget(t.id);
      setOverview(prev => {
        if (!prev) return prev;
        const nextRows = prev.rows.map(r => {
          if (Number(r.user_id) !== Number(t.user_id)) return r;
          const nextTargets = r.targets.filter(item => item.id !== t.id);
          return { ...r, targets: nextTargets, summary: calcRowSummary(nextTargets) };
        });
        return { ...prev, rows: nextRows, summary: recomputeTeamSummary(nextRows, prev.summary) };
      });
      if (detailTarget?.id === t.id) setDetailTarget(null);
      showToast('success', 'Target deleted.');
    } catch (err) {
      setError(err.message || 'Failed to delete target');
    }
  };

  const handleCopyLastMonth = async () => {
    const prevM = shiftMonth(month, -1);
    if (!window.confirm(`Copy all targets from ${formatMonth(prevM)} into ${formatMonth(month)}? (Actuals reset to 0; existing titles skipped.)`)) return;
    setCopying(true);
    setError('');
    try {
      const res = await api.copyTargetsMonth({ from_month: prevM, to_month: month });
      await loadOverview(month);
      showToast('success', `Copied ${res.copiedCount} target${res.copiedCount === 1 ? '' : 's'} from ${formatMonth(prevM)}${res.skippedCount > 0 ? ` (${res.skippedCount} skipped)` : ''}.`);
    } catch (err) {
      setError(err.message || 'Failed to copy targets');
    } finally {
      setCopying(false);
    }
  };

  // Delegated Target Verifiers Modal (Admin only)
  const openVerifiersModal = async () => {
    try {
      setVerifiersList(await api.getTargetVerifiers());
      setShowVerifiersModal(true);
    } catch (err) {
      setError(err.message || 'Failed to load users');
    }
  };

  const handleToggleVerifier = async (emp) => {
    try {
      const updated = await api.updateTargetVerifier(emp.id, !emp.can_manage_targets);
      setVerifiersList(prev => prev.map(u => (u.id === emp.id ? { ...u, can_manage_targets: updated.can_manage_targets } : u)));
    } catch (err) {
      setError(err.message || 'Failed to update verifier permission');
    }
  };

  const uniqueRoles = useMemo(() => {
    return Array.from(new Set((overview?.rows || []).map(r => r.role).filter(Boolean))).sort();
  }, [overview]);

  const filteredRows = useMemo(() => {
    return (overview?.rows || []).filter(r => {
      if (roleFilter && r.role !== roleFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          r.name?.toLowerCase().includes(q) ||
          r.role?.toLowerCase().includes(q) ||
          r.targets?.some(t => t.title.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [overview, roleFilter, search]);

  const canVerifyTarget = (target) => {
    if (!target) return false;
    if (isAdmin) return true;
    return !!permissions.canManageTargets && Number(target.user_id) !== Number(user?.id);
  };

  if (loading && !overview && !myData) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-12 text-center shadow-sm">
        <Loader2 className="w-7 h-7 animate-spin text-amber-500 mx-auto mb-2" />
        <p className="text-sm text-gray-500">Loading targets...</p>
      </div>
    );
  }

  // Shared Target Detail Modal ("Bigger Picture")
  const renderDetailModal = () => {
    if (!detailTarget) return null;
    const st = STATUS_META[detailTarget.status] || STATUS_META.pending;
    const tm = getPctMeta(detailTarget.achievement_pct);
    const editable = scope === 'team' && canVerifyTarget(detailTarget);
    const deletable = scope === 'team' && isAdmin;

    return (
      <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50" onClick={() => setDetailTarget(null)}>
        <div className="bg-white rounded-xl max-w-xl w-full shadow-xl border border-gray-200 overflow-hidden max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
          <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap mb-1">
                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${st.cls}`}>{st.label}</span>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/70">
                  Weight: {detailTarget.weightage}%
                </span>
                <span className="text-[10px] text-gray-500 inline-flex items-center gap-1">
                  <Calendar className="w-3 h-3" /> {formatMonth(detailTarget.target_month)}
                </span>
              </div>
              <h3 className="font-bold text-gray-900 text-base leading-snug">{detailTarget.title}</h3>
              {detailTarget.owner_name && (
                <p className="text-xs text-gray-500 mt-0.5">
                  {detailTarget.owner_name} {detailTarget.owner_role ? `• ${formatRole(detailTarget.owner_role)}` : ''}
                </p>
              )}
            </div>
            <button type="button" onClick={() => setDetailTarget(null)} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg cursor-pointer shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 overflow-y-auto space-y-4">
            {/* Achievement Hero Strip */}
            <div className="p-4 rounded-xl bg-gray-50 border border-gray-200 space-y-2.5">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="text-[11px] uppercase tracking-wide text-gray-500 font-semibold">Verified Achievement</div>
                  <div className="text-2xl font-bold text-gray-900 mt-0.5">
                    {detailTarget.actual_value} <span className="text-sm font-medium text-gray-500">/ {detailTarget.target_value} {detailTarget.unit}</span>
                  </div>
                </div>
                <span className={`text-sm font-bold px-3 py-1 rounded-full border ${tm.cls}`}>
                  {detailTarget.achievement_pct}%
                </span>
              </div>
              <div className="h-2.5 bg-gray-200/70 rounded-full overflow-hidden">
                <div className={`h-full rounded-full transition-all ${tm.bar}`} style={{ width: `${tm.width}%` }} />
              </div>
              <p className="text-[11px] text-gray-500">
                Progress is set and verified by Admin or an authorized target verifier.
              </p>
            </div>

            {/* Full Description */}
            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide">Description &amp; Criteria</div>
              <p className="text-sm text-gray-800 whitespace-pre-wrap leading-relaxed bg-white border border-gray-200 rounded-lg p-3">
                {detailTarget.description || 'No detailed description provided.'}
              </p>
            </div>

            {/* Notes */}
            {(detailTarget.admin_note || detailTarget.employee_note) && (
              <div className="space-y-2">
                {detailTarget.admin_note && (
                  <div className="p-3 rounded-lg bg-amber-50/70 border border-amber-200 text-xs space-y-0.5">
                    <div className="text-[10px] font-semibold text-amber-800 uppercase">Admin / Verifier Feedback</div>
                    <p className="text-gray-800 whitespace-pre-wrap leading-relaxed">{detailTarget.admin_note}</p>
                  </div>
                )}
                {detailTarget.employee_note && (
                  <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 text-xs space-y-0.5">
                    <div className="text-[10px] font-semibold text-gray-500 uppercase">Previous Note</div>
                    <p className="text-gray-700 whitespace-pre-wrap leading-relaxed">{detailTarget.employee_note}</p>
                  </div>
                )}
              </div>
            )}

            {/* Metadata */}
            <div className="pt-2 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
              <span>Assigned by <strong className="text-gray-600">{detailTarget.creator_name || 'Admin'}</strong></span>
              <span>Updated {detailTarget.updated_by_name ? `by ${detailTarget.updated_by_name}` : ''} {detailTarget.updated_at ? `• ${formatTimestamp(detailTarget.updated_at)}` : ''}</span>
            </div>
          </div>

          <div className="px-5 py-3 bg-gray-50 border-t border-gray-200 flex items-center justify-between gap-2">
            <div>
              {deletable && (
                <button
                  type="button"
                  onClick={() => handleDeleteTarget(detailTarget)}
                  className="text-xs font-semibold text-red-600 hover:bg-red-50 border border-red-200 px-3 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setDetailTarget(null)} className="btn-primary text-xs py-1.5 px-3">Close</button>
              {editable && (
                <button
                  type="button"
                  onClick={() => openEditModal(detailTarget)}
                  className="btn-amber text-xs py-1.5 px-4 inline-flex items-center gap-1.5"
                >
                  <Edit2 className="w-3.5 h-3.5" /> {isAdmin ? 'Edit / Update Target' : 'Verify Progress'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  // ── PRIVATE PERSONAL VIEW (Employees — STRICTLY READ-ONLY!) ───────────
  const renderMyTargets = () => {
    const history = myData?.history || [];
    const activeMonthObj = history.find(h => h.target_month === selectedMyMonth) || history[0] || null;
    const sum = activeMonthObj?.summary;
    const pm = getPctMeta(sum?.weightedPct);

    return (
      <div className="space-y-4">
        <div className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-50 text-amber-600 border border-amber-200">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-gray-900">My Monthly Targets</h2>
              <p className="text-xs text-gray-500">
                Private — visible only to you, Admin &amp; HR. Progress is updated and verified by Admin or authorized verifiers.
              </p>
            </div>
          </div>
          {canSwitchScope && (
            <button type="button" onClick={() => setScope('team')} className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" /> Team Targets
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 p-12 text-center shadow-sm">
            <Target className="w-10 h-10 text-gray-300 mx-auto mb-2" />
            <h3 className="text-sm font-semibold text-gray-800">No Targets Assigned Yet</h3>
            <p className="text-xs text-gray-500 max-w-sm mx-auto mt-1">
              Your monthly targets set by Admin will appear here as cards. Click any card to view full details.
            </p>
          </div>
        ) : (
          <>
            <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm flex flex-wrap gap-2">
              {history.map(h => {
                const hb = getPctMeta(h.summary?.weightedPct);
                const isSel = h.target_month === activeMonthObj?.target_month;
                return (
                  <button
                    key={h.target_month}
                    type="button"
                    onClick={() => setSelectedMyMonth(h.target_month)}
                    className={`px-3 py-2 rounded-lg border text-left transition-all cursor-pointer min-w-[116px] ${
                      isSel ? 'border-amber-400 bg-amber-50/60' : 'border-gray-200 bg-white hover:bg-gray-50'
                    }`}
                  >
                    <div className="text-[10px] text-gray-500">{h.monthLabel}</div>
                    <div className="text-sm font-bold text-gray-900">
                      {h.summary?.weightedPct !== null ? `${h.summary.weightedPct}%` : '—'}
                    </div>
                    <div className="h-1 bg-gray-100 rounded-full overflow-hidden mt-1">
                      <div className={`h-full rounded-full ${hb.bar}`} style={{ width: `${hb.width}%` }} />
                    </div>
                  </button>
                );
              })}
            </div>

            {activeMonthObj && (
              <div className="space-y-3">
                <div className="bg-white rounded-xl border border-gray-200 px-5 py-3.5 shadow-sm flex items-center justify-between flex-wrap gap-3">
                  <div>
                    <h3 className="text-base font-bold text-gray-900">{activeMonthObj.monthLabel}</h3>
                    <p className="text-xs text-gray-500">
                      {sum.achievedCount} of {sum.count} target{sum.count === 1 ? '' : 's'} achieved • Click a card for full details
                    </p>
                  </div>
                  <span className={`px-3 py-1 rounded-full text-xs font-bold border ${pm.cls}`}>
                    {sum.weightedPct !== null ? `${sum.weightedPct}% Overall` : 'No data'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {activeMonthObj.targets.map(t => (
                    <TargetCard
                      key={t.id}
                      target={t}
                      canEdit={false}
                      canDelete={false}
                      onOpen={(item) => openDetailModal(item)}
                    />
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {renderDetailModal()}
      </div>
    );
  };

  if (!permissions.canViewAll || scope === 'me') {
    return renderMyTargets();
  }

  // ── ADMIN / HR / AUTHORIZED VERIFIER TEAM VIEW ────────────────────────
  const summary = overview?.summary || {};

  return (
    <div className="space-y-4">
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-medium flex items-center justify-between gap-2">
          <span className="flex items-center gap-2"><AlertTriangle className="w-4 h-4 shrink-0" />{error}</span>
          <button type="button" onClick={() => setError('')} className="text-red-400 hover:text-red-700 font-bold cursor-pointer">✕</button>
        </div>
      )}
      {banner && (
        <div className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
          banner.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'
        }`}>
          <span className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 shrink-0" />{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="opacity-60 hover:opacity-100 cursor-pointer">✕</button>
        </div>
      )}

      {/* Header Card */}
      <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <Target className="w-5 h-5 text-amber-500" />
            <h2 className="text-base font-bold text-gray-900">Monthly Targets</h2>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200">
              {isAdmin ? 'Admin' : permissions.canManageTargets ? 'Verifier' : 'HR View'}
            </span>
          </div>
          <p className="text-xs text-gray-500 mt-0.5">
            Private monthly target cards. Progress is updated &amp; verified only by Admin or authorized verifiers.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {canSwitchScope && (
            <button type="button" onClick={() => setScope('me')} className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5" /> My Targets
            </button>
          )}

          <div className="flex items-center bg-gray-50 rounded-lg p-0.5 border border-gray-200">
            <button type="button" onClick={() => setMonth(prev => shiftMonth(prev, -1))} className="p-1.5 hover:bg-white rounded text-gray-500 cursor-pointer" title="Previous month">
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <input
              type="month"
              value={month}
              onChange={e => e.target.value && setMonth(e.target.value)}
              className="bg-transparent text-xs font-semibold text-gray-700 px-1.5 py-1 focus:outline-none cursor-pointer"
            />
            {monthLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500 mr-1" />}
            <button type="button" onClick={() => setMonth(prev => shiftMonth(prev, 1))} className="p-1.5 hover:bg-white rounded text-gray-500 cursor-pointer" title="Next month">
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {isAdmin && (
            <>
              <button
                type="button"
                onClick={openVerifiersModal}
                className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-gray-500" /> Verifiers
              </button>
              <button
                type="button"
                disabled={copying}
                onClick={handleCopyLastMonth}
                className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5 disabled:opacity-50"
              >
                {copying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Copy className="w-3.5 h-3.5 text-gray-500" />}
                Copy Last Month
              </button>
              <button
                type="button"
                onClick={() => openCreateModal('')}
                className="btn-amber text-xs py-1.5 px-3 flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Add Target
              </button>
            </>
          )}
        </div>
      </div>

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 shadow-sm">
          <div className="text-[11px] text-gray-500">Employees with Targets</div>
          <div className="text-lg font-bold text-gray-900 mt-0.5">
            {summary.employeesWithTargets || 0} <span className="text-xs font-normal text-gray-400">/ {summary.totalEmployees || 0}</span>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 shadow-sm">
          <div className="text-[11px] text-gray-500">Team Avg Achievement</div>
          <div className="text-lg font-bold text-gray-900 mt-0.5">
            {summary.teamAvgPct !== null && summary.teamAvgPct !== undefined ? `${summary.teamAvgPct}%` : '—'}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 shadow-sm">
          <div className="text-[11px] text-gray-500">Targets Achieved (100%)</div>
          <div className="text-lg font-bold text-emerald-700 mt-0.5">
            {summary.totalAchieved || 0} <span className="text-xs font-normal text-gray-400">/ {summary.totalTargets || 0}</span>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 shadow-sm">
          <div className="text-[11px] text-gray-500">Below 70%</div>
          <div className={`text-lg font-bold mt-0.5 ${summary.below70Count > 0 ? 'text-red-600' : 'text-gray-700'}`}>
            {summary.below70Count || 0}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search employee, role, or target..."
            className="input-field pl-8 py-1.5 text-xs"
          />
        </div>
        <select value={roleFilter} onChange={e => setRoleFilter(e.target.value)} className="input-field w-auto py-1.5 text-xs cursor-pointer">
          <option value="">All Roles</option>
          {uniqueRoles.map(r => (
            <option key={r} value={r}>{formatRole(r)}</option>
          ))}
        </select>
      </div>

      {/* Team-Style Single Person Cards Grid  OR  Selected Person's Targets */}
      {(() => {
        const selectedEmp = selectedEmpId
          ? (overview?.rows || []).find(r => Number(r.user_id) === Number(selectedEmpId)) || null
          : null;

        if (selectedEmp) {
          const pm = getPctMeta(selectedEmp.summary.weightedPct);
          return (
            <div className="space-y-4">
              <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedEmpId(null)}
                    className="p-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600 cursor-pointer shrink-0"
                    title="Back to all team members"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div className="w-10 h-10 rounded-full bg-gray-100 border border-gray-200 flex items-center justify-center text-sm font-semibold text-gray-600 shrink-0">
                    {selectedEmp.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-base font-bold text-gray-900">{selectedEmp.name}</h3>
                      <span className="text-[10px] text-amber-700 font-semibold uppercase">{formatRole(selectedEmp.role)}</span>
                    </div>
                    <p className="text-xs text-gray-500">
                      {selectedEmp.targets.length > 0
                        ? `${selectedEmp.summary.achievedCount} of ${selectedEmp.summary.count} targets achieved • Weight sum: ${selectedEmp.summary.totalWeight}%`
                        : `No targets set for ${formatMonth(month)}`}
                      {selectedEmp.prevWeightedPct !== null && selectedEmp.prevWeightedPct !== undefined
                        ? ` • Last month: ${selectedEmp.prevWeightedPct}%`
                        : ''}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 flex-wrap">
                  {selectedEmp.targets.length > 0 && (
                    <span className={`px-3 py-1 rounded-full text-xs font-bold border ${pm.cls}`}>
                      {selectedEmp.summary.weightedPct}% Overall
                    </span>
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => openCreateModal(selectedEmp.user_id)}
                      className="btn-amber text-xs py-1.5 px-3 flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Target
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedEmpId(null)}
                    className="btn-primary text-xs py-1.5 px-3"
                  >
                    Back to Team
                  </button>
                </div>
              </div>

              {selectedEmp.targets.length === 0 ? (
                <div className="bg-white rounded-xl border border-gray-200 p-12 text-center shadow-sm">
                  <Target className="w-10 h-10 text-gray-300 mx-auto mb-2" />
                  <h4 className="text-sm font-semibold text-gray-800">No Targets for {formatMonth(month)}</h4>
                  <p className="text-xs text-gray-500 mt-1">
                    {isAdmin ? `Click "Add Target" above to assign a monthly target for ${selectedEmp.name}.` : 'No targets assigned yet for this month.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {selectedEmp.targets.map(t => (
                    <TargetCard
                      key={t.id}
                      target={t}
                      canEdit={canVerifyTarget(t)}
                      canDelete={isAdmin}
                      onOpen={(item) => openDetailModal(item, selectedEmp)}
                      onEdit={(item) => openEditModal(item)}
                      onDelete={(item) => handleDeleteTarget(item)}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        }

        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {filteredRows.map(emp => {
              const hasTargets = emp.targets.length > 0;
              const pm = getPctMeta(emp.summary.weightedPct);

              return (
                <div
                  key={emp.user_id}
                  onClick={() => setSelectedEmpId(emp.user_id)}
                  className="bg-white border border-gray-200 rounded-xl p-4 group hover:shadow-md hover:border-amber-300 transition-all cursor-pointer flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-full bg-gray-100 border border-gray-200 flex items-center justify-center text-sm font-semibold text-gray-600 shrink-0">
                        {emp.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-900 truncate group-hover:text-amber-800 transition-colors">
                          {emp.name}
                        </p>
                        <p className="text-[10px] text-amber-700 font-semibold uppercase truncate">
                          {formatRole(emp.role)}
                        </p>
                      </div>
                    </div>
                    {hasTargets ? (
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border shrink-0 ${pm.cls}`}>
                        {emp.summary.weightedPct}%
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-gray-100 text-gray-400 border border-gray-200 shrink-0">
                        —
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                        <div className={`h-full rounded-full transition-all ${pm.bar}`} style={{ width: `${hasTargets ? pm.width : 0}%` }} />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-gray-500 font-medium">
                        {hasTargets
                          ? `${emp.summary.achievedCount} of ${emp.summary.count} achieved`
                          : 'No targets set'}
                      </span>
                      {emp.prevWeightedPct !== null && emp.prevWeightedPct !== undefined && (
                        <span className="text-[10px] text-gray-400">Prev: {emp.prevWeightedPct}%</span>
                      )}
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-gray-100 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-gray-400 group-hover:text-amber-700 transition-colors">
                      {hasTargets ? 'View Targets →' : 'Open Profile →'}
                    </span>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); openCreateModal(emp.user_id); }}
                        className="text-[10px] font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-md inline-flex items-center gap-0.5 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Target
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* Target Detail Modal */}
      {renderDetailModal()}

      {/* ── ADMIN CREATE / EDIT  OR  VERIFIER UPDATE MODAL ─────────────── */}
      {showTargetModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50" onClick={() => setShowTargetModal(false)}>
          <div className="bg-white rounded-xl max-w-lg w-full shadow-xl border border-gray-200 overflow-hidden max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900 text-sm">
                  {editingTarget
                    ? (isAdmin ? 'Edit / Update Target' : 'Verify Target Progress')
                    : `Add Target — ${formatMonth(month)}`}
                </h3>
                <p className="text-xs text-gray-500">
                  {editingTarget && !isAdmin
                    ? `${editingTarget.title} (Target: ${editingTarget.target_value} ${editingTarget.unit})`
                    : 'Private to the selected employee, Admin & HR.'}
                </p>
              </div>
              <button type="button" onClick={() => setShowTargetModal(false)} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTarget} className="p-5 space-y-3 overflow-y-auto text-xs">
              {modalError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-red-700 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />{modalError}
                </div>
              )}

              {isAdmin && (
                <>
                  <div>
                    <label className="text-[11px] font-semibold text-gray-600 block mb-1">Employee</label>
                    <select
                      value={form.user_id}
                      disabled={!!editingTarget}
                      onChange={e => setForm({ ...form, user_id: e.target.value })}
                      className="input-field py-1.5 text-xs disabled:bg-gray-50"
                      required
                    >
                      <option value="">Select employee...</option>
                      {(overview?.rows || []).map(emp => (
                        <option key={emp.user_id} value={emp.user_id}>{emp.name} ({formatRole(emp.role)})</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] font-semibold text-gray-600 block mb-1">Target Title</label>
                    <input
                      value={form.title}
                      onChange={e => setForm({ ...form, title: e.target.value })}
                      placeholder="e.g., Complete 2 PCB revisions / Close 3 hires / Publish 4 SOPs"
                      className="input-field text-xs"
                      required
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-semibold text-gray-600 block mb-1">Description / Criteria (Optional)</label>
                    <textarea
                      rows={2}
                      value={form.description}
                      onChange={e => setForm({ ...form, description: e.target.value })}
                      placeholder="What counts as achieved..."
                      className="input-field text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div>
                      <label className="text-[11px] font-semibold text-gray-600 block mb-1">Target</label>
                      <input type="number" min="0.01" step="any" value={form.target_value} onChange={e => setForm({ ...form, target_value: e.target.value })} className="input-field py-1.5 text-xs font-semibold" required />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-gray-600 block mb-1">Achieved</label>
                      <input type="number" min="0" step="any" value={form.actual_value} onChange={e => setForm({ ...form, actual_value: e.target.value })} className="input-field py-1.5 text-xs font-semibold" />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-gray-600 block mb-1">Unit</label>
                      <input value={form.unit} onChange={e => setForm({ ...form, unit: e.target.value })} placeholder="%, nos, hrs" className="input-field py-1.5 text-xs" />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-gray-600 block mb-1">Weight %</label>
                      <input type="number" min="0" max="100" value={form.weightage} onChange={e => setForm({ ...form, weightage: e.target.value })} className="input-field py-1.5 text-xs font-semibold" />
                    </div>
                  </div>
                </>
              )}

              {!isAdmin && editingTarget && (
                <div>
                  <label className="text-[11px] font-semibold text-gray-600 block mb-1">
                    Verified Achieved ({editingTarget.unit}) — Target: {editingTarget.target_value}
                  </label>
                  <input type="number" min="0" step="any" value={form.actual_value} onChange={e => setForm({ ...form, actual_value: e.target.value })} className="input-field py-1.5 text-sm font-semibold" required />
                </div>
              )}

              <div>
                <label className="text-[11px] font-semibold text-gray-600 block mb-1">Status</label>
                <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value })} className="input-field py-1.5 text-xs">
                  {Object.entries(STATUS_META).map(([val, meta]) => (
                    <option key={val} value={val}>{meta.label}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-gray-600 block mb-1">
                  {isAdmin ? 'Admin Feedback / Note (Optional)' : 'Verification Note (Optional)'}
                </label>
                <textarea
                  rows={2}
                  value={form.admin_note}
                  onChange={e => setForm({ ...form, admin_note: e.target.value })}
                  placeholder="Feedback visible to this employee..."
                  className="input-field text-xs"
                />
              </div>

              <label className="flex items-center gap-2 cursor-pointer text-xs text-gray-700 pt-1">
                <input type="checkbox" checked={form.notify} onChange={e => setForm({ ...form, notify: e.target.checked })} className="w-4 h-4 rounded text-amber-600 focus:ring-amber-500" />
                <Bell className="w-3.5 h-3.5 text-amber-600" />
                <span>Notify employee via bell notification</span>
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                <button type="button" onClick={() => setShowTargetModal(false)} className="btn-primary text-xs py-1.5 px-3">Cancel</button>
                <button type="submit" disabled={savingTarget} className="btn-amber text-xs py-1.5 px-4 flex items-center gap-1.5 disabled:opacity-50">
                  {savingTarget && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {savingTarget ? 'Saving...' : (editingTarget ? (isAdmin ? 'Save Changes' : 'Save Verification') : 'Add Target')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL: DELEGATE TARGET VERIFIER ACCESS (Admin Only) ────────── */}
      {showVerifiersModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50" onClick={() => setShowVerifiersModal(false)}>
          <div className="bg-white rounded-xl max-w-lg w-full shadow-xl border border-gray-200 overflow-hidden max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900 text-sm">Delegate Target Verifiers</h3>
                <p className="text-xs text-gray-500">Authorized verifiers can update progress &amp; status on others&apos; targets (never their own).</p>
              </div>
              <button type="button" onClick={() => setShowVerifiersModal(false)} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 overflow-y-auto">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input type="text" value={verifierSearch} onChange={e => setVerifierSearch(e.target.value)} placeholder="Search user..." className="input-field pl-8 py-1.5 text-xs" />
              </div>
              <div className="divide-y divide-gray-100 border border-gray-200 rounded-lg overflow-hidden">
                {verifiersList
                  .filter(u => !verifierSearch.trim() || u.name.toLowerCase().includes(verifierSearch.trim().toLowerCase()) || (u.role || '').toLowerCase().includes(verifierSearch.trim().toLowerCase()))
                  .map(emp => (
                    <div key={emp.id} className="p-3 flex items-center justify-between gap-3 bg-white hover:bg-gray-50">
                      <div>
                        <div className="text-xs font-semibold text-gray-900">{emp.name}</div>
                        <div className="text-[10px] text-gray-500 uppercase">{formatRole(emp.role)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleVerifier(emp)}
                        className={`px-3 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                          emp.can_manage_targets ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        {emp.can_manage_targets ? 'Verifier: ON' : 'Verifier: OFF'}
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
