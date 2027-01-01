import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Award, Trophy, Download, Plus, Settings2, Users, Table2, BarChart3,
  ChevronLeft, ChevronRight, Lock, Check, Trash2, Edit2, X, Search,
  Bell, Sparkles, AlertTriangle, Loader2, Eye, MessageSquare,
  CheckCircle2, XCircle, ShieldAlert, UserPlus, UserMinus
} from 'lucide-react';
import { api } from '../lib/api';

// Native DoneIt palette — light, calm, crisp
const SCORE_META = {
  1: {
    label: 'Highest',
    pill: 'bg-emerald-500 text-white border-emerald-500',
    soft: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    bar: 'bg-emerald-500',
    idle: 'bg-white text-gray-500 border-gray-200 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-300'
  },
  2: {
    label: 'Good',
    pill: 'bg-blue-500 text-white border-blue-500',
    soft: 'bg-blue-50 text-blue-700 border-blue-200',
    bar: 'bg-blue-500',
    idle: 'bg-white text-gray-500 border-gray-200 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-300'
  },
  3: {
    label: 'Average',
    pill: 'bg-amber-500 text-white border-amber-500',
    soft: 'bg-amber-50 text-amber-800 border-amber-200',
    bar: 'bg-amber-500',
    idle: 'bg-white text-gray-500 border-gray-200 hover:bg-amber-50 hover:text-amber-800 hover:border-amber-300'
  },
  4: {
    label: 'Below Avg',
    pill: 'bg-orange-500 text-white border-orange-500',
    soft: 'bg-orange-50 text-orange-700 border-orange-200',
    bar: 'bg-orange-500',
    idle: 'bg-white text-gray-500 border-gray-200 hover:bg-orange-50 hover:text-orange-700 hover:border-orange-300'
  },
  5: {
    label: 'Lowest',
    pill: 'bg-red-500 text-white border-red-500',
    soft: 'bg-red-50 text-red-700 border-red-200',
    bar: 'bg-red-500',
    idle: 'bg-white text-gray-500 border-gray-200 hover:bg-red-50 hover:text-red-700 hover:border-red-300'
  }
};

const getShortParamName = (name) => {
  if (!name) return '';
  const lower = name.toLowerCase();
  if (lower.startsWith('performance')) return 'Performance';
  if (lower.startsWith('attendance')) return 'Attendance';
  if (lower.startsWith('attitude')) return 'Attitude';
  if (lower.startsWith('training material')) return 'Knowledge';
  if (lower.startsWith('skill upgradation')) return 'Skill Upgrade';
  if (lower.startsWith('special effort')) return 'Special Efforts';
  return name.length > 18 ? `${name.slice(0, 16)}…` : name;
};

const getPctMeta = (pct) => {
  if (pct === null || pct === undefined || isNaN(pct)) {
    return { label: 'Not Rated', cls: 'bg-gray-100 text-gray-500 border-gray-200', bar: 'bg-gray-200', pctWidth: 0 };
  }
  const n = Number(pct);
  const pctWidth = Math.max(6, Math.min(100, Math.round(n)));
  if (n >= 85) return { label: 'Excellent', cls: SCORE_META[1].soft, bar: SCORE_META[1].bar, pctWidth };
  if (n >= 70) return { label: 'Good', cls: SCORE_META[2].soft, bar: SCORE_META[2].bar, pctWidth };
  if (n >= 50) return { label: 'Needs Focus', cls: SCORE_META[3].soft, bar: SCORE_META[3].bar, pctWidth };
  return { label: 'Below 50%', cls: SCORE_META[5].soft, bar: SCORE_META[5].bar, pctWidth };
};

const buildDefaultMap = (weightage) => {
  const w = Number(weightage) || 10;
  if (w === 40) return { 1: 40, 2: 35, 3: 30, 4: 20, 5: 10 };
  if (w === 20) return { 1: 20, 2: 17, 3: 15, 4: 7, 5: 5 };
  if (w === 10) return { 1: 10, 2: 8, 3: 6, 4: 4, 5: 2 };
  return {
    1: w,
    2: Math.round(w * 0.85),
    3: Math.round(w * 0.7),
    4: Math.round(w * 0.4),
    5: Math.round(w * 0.2)
  };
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

const formatRole = (role) =>
  role ? role.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Employee';

const formatNoteDate = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
};

const LowScoreWarningBanner = ({ lowStreak, lowStreakMonths = [] }) => {
  if (!lowStreak || lowStreak < 1) return null;
  const monthsText = lowStreakMonths.map(m => `${m.monthLabel}: ${m.pct}%`).join(' • ');

  if (lowStreak >= 4) {
    return (
      <div className="p-4 rounded-xl bg-red-50 border border-red-300 flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <h4 className="text-sm font-semibold text-red-800">
            Critical Notice: {lowStreak} Consecutive Months Below 50%
          </h4>
          <p className="text-xs text-red-700 leading-relaxed">
            Your performance rating has remained below <strong>50%</strong> for <strong>{lowStreak} consecutive months</strong> ({monthsText}). A fourth consecutive month below 50% cannot be tolerated — please meet Admin &amp; HR immediately regarding your fit with the company.
          </p>
        </div>
      </div>
    );
  }

  if (lowStreak === 3) {
    return (
      <div className="p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <h4 className="text-sm font-semibold text-red-800">
            Performance Warning: 3 Consecutive Months Below 50%
          </h4>
          <p className="text-xs text-red-700 leading-relaxed">
            Your rating has been below <strong>50%</strong> for <strong>3 consecutive months</strong> ({monthsText}). Please understand that you may not be the right fit for the company if this continues — either <strong>improve significantly next month</strong> or consider exploring new opportunities. <strong>A fourth consecutive month below 50% will not be tolerated.</strong>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5">
      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
      <p className="text-xs text-amber-900 leading-relaxed">
        <strong>Heads-Up Notice:</strong> Your rating has been below <strong>50%</strong> ({monthsText}). Please focus on improving next month — 3 consecutive months below 50% will trigger a formal performance warning.
      </p>
    </div>
  );
};

export default function RatingsTab({ user }) {
  const isAdmin = user?.role === 'admin';
  const isHR = user?.role === 'hr';

  const [month, setMonth] = useState(getCurrentMonth());
  const [scope, setScope] = useState(isAdmin || isHR ? 'team' : 'me'); // 'team' | 'me'
  const [sheetMode, setSheetMode] = useState('official'); // 'official' | 'review'
  const [viewMode, setViewMode] = useState('sheet'); // 'sheet' | 'insights'
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');

  const [loading, setLoading] = useState(true);
  const [monthLoading, setMonthLoading] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const hasLoadedRef = useRef(false);
  const canViewAllRef = useRef(isAdmin || isHR);

  const [myData, setMyData] = useState(null);
  const [selectedMyMonth, setSelectedMyMonth] = useState('');
  const [overview, setOverview] = useState(null);

  const [savingMap, setSavingMap] = useState({});
  const [savedMap, setSavedMap] = useState({});
  const saveSeqRef = useRef({});
  const pendingNotifFocusRef = useRef(null);
  const focusOverrideScopeRef = useRef(false);
  const [notifFocusSeq, setNotifFocusSeq] = useState(0);

  const applyRatingFocus = useCallback((focus) => {
    if (!focus) return;
    if (focus.scope === 'me') {
      focusOverrideScopeRef.current = true;
      setScope('me');
      if (focus.month && /^\d{4}-\d{2}$/.test(focus.month)) {
        setSelectedMyMonth(focus.month);
      }
      return;
    }
    if (focus.scope === 'team') {
      focusOverrideScopeRef.current = true;
      setScope('team');
      if (focus.month && /^\d{4}-\d{2}$/.test(focus.month)) {
        setMonth(focus.month);
      }
      if (focus.employeeName) {
        pendingNotifFocusRef.current = focus;
        setNotifFocusSeq(s => s + 1);
      }
    }
  }, []);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('doneit_rating_focus');
      if (raw) {
        sessionStorage.removeItem('doneit_rating_focus');
        applyRatingFocus(JSON.parse(raw));
      }
    } catch {}
    const onFocusEvent = (e) => {
      try { sessionStorage.removeItem('doneit_rating_focus'); } catch {}
      applyRatingFocus(e.detail);
    };
    window.addEventListener('focus-rating-notification', onFocusEvent);
    return () => window.removeEventListener('focus-rating-notification', onFocusEvent);
  }, [applyRatingFocus]);

  useEffect(() => {
    const pending = pendingNotifFocusRef.current;
    if (!pending || !overview?.rows?.length) return;
    if (pending.month && overview.month !== pending.month) return;
    const targetName = pending.employeeName?.toLowerCase().trim();
    const row = overview.rows.find(r => (r.name || '').toLowerCase().trim() === targetName)
      || overview.rows.find(r => (r.name || '').toLowerCase().includes(targetName));
    if (row) {
      pendingNotifFocusRef.current = null;
      setActiveRowUserId(row.user_id);
      setModalTab(pending.modalTab || 'concerns');
      setModalNoteDraft('');
      setModalStatus(null);
      setConcernForm({ criterion_id: '', suggested_score: '', reason: '' });
    }
  }, [overview, notifFocusSeq]);

  // Row Detail Modal (Improvement Note + Separate Reviews + Concerns)
  const [activeRowUserId, setActiveRowUserId] = useState(null);
  const [modalTab, setModalTab] = useState('note'); // 'note' | 'concerns'
  const [modalNoteDraft, setModalNoteDraft] = useState('');
  const [savingModalNote, setSavingModalNote] = useState(false);
  const [modalStatus, setModalStatus] = useState(null); // { type: 'success' | 'error', text: string } | null
  const [concernForm, setConcernForm] = useState({ criterion_id: '', suggested_score: '', reason: '' });
  const [submittingConcern, setSubmittingConcern] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState({});

  // Parameters Modal (Admin only)
  const [showCriteriaModal, setShowCriteriaModal] = useState(false);
  const [allCriteria, setAllCriteria] = useState([]);
  const [newCrit, setNewCrit] = useState({ name: '', description: '', weightage: 10, score_map: buildDefaultMap(10) });
  const [editingCrit, setEditingCrit] = useState(null);

  // Raters Modal (Admin only)
  const [showRatersModal, setShowRatersModal] = useState(false);
  const [ratersList, setRatersList] = useState([]);
  const [raterSearch, setRaterSearch] = useState('');

  // Rating Members Modal — Add / Remove people from the rating system (Admin only)
  const [showMembersModal, setShowMembersModal] = useState(false);
  const [membersList, setMembersList] = useState([]);
  const [memberSearch, setMemberSearch] = useState('');
  const [memberBusyMap, setMemberBusyMap] = useState({});

  // Stored Monthly Top Performers (>80%) history
  const [topPerformersHistory, setTopPerformersHistory] = useState([]);

  // Fixed upward hover popover for truncated parameter & employee names (never clipped by overflow-x-auto)
  const [hoveredTip, setHoveredTip] = useState(null);
  const showHoverTip = (e, title, badge = '', subtitle = '') => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rawX = rect.left + rect.width / 2;
    const x = Math.max(140, Math.min((window.innerWidth || 1200) - 140, rawX));
    setHoveredTip({ title, badge, subtitle, x, y: rect.top - 8 });
  };
  const hideHoverTip = () => setHoveredTip(null);

  const permissions = overview?.permissions || myData?.permissions || {
    isAdmin,
    isHR,
    canManageRatings: isAdmin || !!user?.can_manage_ratings,
    canViewAll: isAdmin || isHR || !!user?.can_manage_ratings
  };

  const loadMyRatings = useCallback(async () => {
    try {
      const res = await api.getMyRatings();
      setMyData(res);
      if (res?.history?.length > 0) {
        setSelectedMyMonth(prev => prev || res.history[0].rating_month);
      }
      if (res?.permissions?.canViewAll && !isAdmin && !isHR && !focusOverrideScopeRef.current) {
        setScope(prev => (prev === 'me' ? 'team' : prev));
      }
      return res;
    } catch (err) {
      setError(err.message || 'Failed to load your ratings');
      return null;
    }
  }, [isAdmin, isHR]);

  const loadOverview = useCallback(async (targetMonth) => {
    try {
      const res = await api.getRatingsOverview(targetMonth);
      setOverview(res);
      return res;
    } catch (err) {
      if (err.message?.includes('Access denied')) {
        setScope('me');
      } else {
        setError(err.message || 'Failed to load team ratings');
      }
      return null;
    }
  }, []);

  const getTeamBandLabel = (pct) => {
    if (pct === null || pct === undefined || isNaN(pct)) return 'Not Rated';
    if (pct >= 85) return 'Excellent';
    if (pct >= 70) return 'Good';
    if (pct >= 50) return 'Needs Focus';
    return 'Below 50% (Critical)';
  };

  const recomputeSummary = useCallback((rows, criteria, prevSummary = {}) => {
    const ratedRows = rows.filter(r => r.totalPct !== null && r.totalPct !== undefined);
    const teamAvgPct = ratedRows.length > 0
      ? Math.round((ratedRows.reduce((s, r) => s + r.totalPct, 0) / ratedRows.length) * 10) / 10
      : null;
    const eotmWinners = rows
      .filter(r => r.is_employee_of_month)
      .map(r => ({ user_id: r.user_id, name: r.name, role: r.role, totalPct: r.totalPct, eotm_note: r.eotm_note }));
    const topPerformers = rows
      .filter(r => r.totalPct !== null && r.totalPct > 80)
      .sort((a, b) => b.totalPct - a.totalPct)
      .map(r => ({ user_id: r.user_id, name: r.name, role: r.role, totalPct: r.totalPct }));
    const below50TwoMonthsCount = rows.filter(r => r.lowStreak >= 3).length;
    const totalOpenConcerns = rows.reduce((s, r) => s + (r.openConcernsCount || 0), 0);
    const criteriaAverages = (criteria || []).map(c => {
      const vals = rows.map(r => r.pointsMap?.[c.id]).filter(v => v !== null && v !== undefined);
      const scoreVals = rows.map(r => r.scores?.[c.id]).filter(v => v >= 1 && v <= 5);
      const avgPts = vals.length > 0 ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
      const avgScore = scoreVals.length > 0 ? Math.round((scoreVals.reduce((a, b) => a + b, 0) / scoreVals.length) * 10) / 10 : null;
      return { id: c.id, name: c.name, weightage: c.weightage, avgPts, avgScore, count: vals.length };
    });
    return {
      ...prevSummary,
      totalEmployees: rows.length,
      ratedCount: ratedRows.length,
      teamAvgPct,
      teamBand: getTeamBandLabel(teamAvgPct),
      eotmWinners,
      topPerformers,
      below50TwoMonthsCount,
      totalOpenConcerns,
      criteriaAverages
    };
  }, []);

  useEffect(() => {
    let active = true;
    const init = async () => {
      if (!hasLoadedRef.current) {
        setLoading(true);
      } else {
        setMonthLoading(true);
      }
      setError('');
      let allowed = canViewAllRef.current;
      if (!hasLoadedRef.current) {
        const myRes = await loadMyRatings();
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
  }, [isAdmin, isHR, month, loadMyRatings, loadOverview]);

  useEffect(() => {
    if (viewMode === 'insights' && permissions.canViewAll) {
      api.getTopPerformers()
        .then(res => setTopPerformersHistory(res?.history || []))
        .catch(() => {});
    }
  }, [viewMode, permissions.canViewAll, month]);

  const markSaved = (userId) => {
    setSavedMap(prev => ({ ...prev, [userId]: true }));
    setTimeout(() => setSavedMap(prev => ({ ...prev, [userId]: false })), 1500);
  };

  const computeLocalCalc = useCallback((scoresObj, criteriaList) => {
    let earnedPoints = 0;
    let totalWeightage = 0;
    let filledCount = 0;
    const pointsMap = {};
    const scoreVals = [];
    for (const c of (criteriaList || [])) {
      const w = Number(c.weightage) || 0;
      totalWeightage += w;
      const s = Number(scoresObj?.[c.id]);
      if (s >= 1 && s <= 5) {
        const sMap = c.score_map || buildDefaultMap(w);
        const pts = Number(sMap[s] ?? sMap[String(s)] ?? 0);
        pointsMap[c.id] = pts;
        earnedPoints += pts;
        filledCount++;
        scoreVals.push(s);
      } else {
        pointsMap[c.id] = null;
      }
    }
    if (filledCount === 0) {
      return { pointsMap, earnedPoints: null, totalWeightage, totalPct: null, avgScore: null, band: 'Not Rated', is_top_performer: false };
    }
    const roundedEarned = Math.round(earnedPoints * 10) / 10;
    const totalPct = totalWeightage > 0 ? Math.round((earnedPoints / totalWeightage) * 1000) / 10 : null;
    const avgScore = Math.round((scoreVals.reduce((a, b) => a + b, 0) / scoreVals.length) * 10) / 10;
    return {
      pointsMap,
      earnedPoints: roundedEarned,
      totalWeightage,
      totalPct,
      avgScore,
      band: getTeamBandLabel(totalPct),
      is_top_performer: totalPct !== null && totalPct > 80
    };
  }, []);

  const handleSaveEntry = async (row, nextScores, nextNote, notify = false, scoresPatch = nextScores) => {
    const isEditingReview = !permissions.isAdmin && sheetMode === 'review';
    if (isEditingReview && !row.canSubmitReview) return false;
    if (!isEditingReview && !row.canEditOfficial) return false;

    const uid = row.user_id;
    const seq = (saveSeqRef.current[uid] || 0) + 1;
    saveSeqRef.current[uid] = seq;

    // Clean snapshot of this single row for rollback if server fails
    const prevRowSnapshot = row;

    // 1. Instant 0ms optimistic update (zero wait for server round-trip!)
    setOverview(prev => {
      if (!prev) return prev;
      const calc = computeLocalCalc(nextScores, prev.criteria);
      const nextRows = prev.rows.map(r => {
        if (Number(r.user_id) !== Number(uid)) return r;
        if (isEditingReview) {
          const updatedReview = {
            ...(r.myReview || { rated_by: user.id, rated_by_name: user.name || 'Reviewer', rated_by_role: user.role || '' }),
            scores: nextScores,
            pointsMap: calc.pointsMap,
            earnedPoints: calc.earnedPoints,
            totalPct: calc.totalPct,
            improvement_note: nextNote !== undefined ? nextNote : (r.myReview?.improvement_note || '')
          };
          const others = (r.reviewerRatings || []).filter(rv => Number(rv.rated_by) !== Number(user.id));
          return { ...r, myReview: updatedReview, reviewerRatings: [updatedReview, ...others] };
        }
        return {
          ...r,
          scores: nextScores,
          pointsMap: calc.pointsMap,
          earnedPoints: calc.earnedPoints,
          totalWeightage: calc.totalWeightage,
          totalPct: calc.totalPct,
          avgScore: calc.avgScore,
          band: calc.band,
          is_top_performer: calc.is_top_performer,
          improvement_note: nextNote !== undefined ? nextNote : r.improvement_note
        };
      });
      return {
        ...prev,
        rows: nextRows,
        summary: isEditingReview ? prev.summary : recomputeSummary(nextRows, prev.criteria, prev.summary)
      };
    });

    setSavingMap(prev => ({ ...prev, [uid]: true }));
    setError('');
    try {
      // 2. Send ONLY the changed score(s) so backend runs 1 upsert instead of 6!
      const saved = await api.saveRatingEntry({
        user_id: uid,
        rating_month: month,
        scores: scoresPatch,
        improvement_note: nextNote,
        notify: !isEditingReview && notify
      });

      // Ignore stale responses if the user already clicked another score on this row
      if (saveSeqRef.current[uid] === seq) {
        setOverview(prev => {
          if (!prev) return prev;
          const nextRows = prev.rows.map(r => {
            if (Number(r.user_id) !== Number(uid)) return r;
            if (isEditingReview) {
              const updatedReview = {
                rating_id: saved.rating_id,
                rated_by: user.id,
                rated_by_name: user.name || 'Reviewer',
                rated_by_role: user.role || '',
                scores: saved.scores || {},
                pointsMap: saved.pointsMap || {},
                earnedPoints: saved.earnedPoints,
                totalPct: saved.totalPct,
                improvement_note: saved.improvement_note ?? nextNote ?? r.myReview?.improvement_note ?? '',
                updated_at: saved.updated_at
              };
              const others = (r.reviewerRatings || []).filter(rv => Number(rv.rated_by) !== Number(user.id));
              return { ...r, myReview: updatedReview, reviewerRatings: [updatedReview, ...others] };
            }
            return {
              ...r,
              rating_id: saved.rating_id,
              scores: saved.scores || {},
              pointsMap: saved.pointsMap || {},
              earnedPoints: saved.earnedPoints,
              totalWeightage: saved.totalWeightage ?? r.totalWeightage,
              totalPct: saved.totalPct,
              avgScore: saved.avgScore,
              band: saved.band || getTeamBandLabel(saved.totalPct),
              is_top_performer: saved.is_top_performer ?? (saved.totalPct !== null && saved.totalPct > 80),
              improvement_note: saved.improvement_note ?? nextNote ?? r.improvement_note ?? '',
              updated_at: saved.updated_at,
              rated_by_name: user.name || r.rated_by_name
            };
          });
          return {
            ...prev,
            rows: nextRows,
            summary: isEditingReview ? prev.summary : recomputeSummary(nextRows, prev.criteria, prev.summary)
          };
        });
        if (!isEditingReview && Number(uid) === Number(user.id)) loadMyRatings();
        markSaved(uid);
      }
      return true;
    } catch (err) {
      // Roll back ONLY if this is still the latest attempt for this row
      if (saveSeqRef.current[uid] === seq && prevRowSnapshot) {
        setOverview(prev => {
          if (!prev) return prev;
          const nextRows = prev.rows.map(r => (Number(r.user_id) === Number(uid) ? prevRowSnapshot : r));
          return {
            ...prev,
            rows: nextRows,
            summary: isEditingReview ? prev.summary : recomputeSummary(nextRows, prev.criteria, prev.summary)
          };
        });
      }
      setError(err.message || 'Failed to save rating');
      return false;
    } finally {
      if (saveSeqRef.current[uid] === seq) {
        setSavingMap(prev => ({ ...prev, [uid]: false }));
      }
    }
  };

  const handleScoreClick = (row, criterionId, value) => {
    const isEditingReview = !permissions.isAdmin && sheetMode === 'review';
    const currentScores = isEditingReview ? (row.myReview?.scores || {}) : (row.scores || {});
    const current = currentScores[criterionId];
    const nextVal = Number(current) === Number(value) ? null : value;
    const nextScores = { ...currentScores, [criterionId]: nextVal };
    handleSaveEntry(row, nextScores, undefined, false, { [criterionId]: nextVal });
  };

  const openRowModal = (row, tab = 'note') => {
    setActiveRowUserId(row.user_id);
    setModalTab(tab);
    setModalNoteDraft('');
    setModalStatus(null);
    setConcernForm({ criterion_id: '', suggested_score: '', reason: '' });
  };

  const handleSaveModalNote = async (row, notify = false) => {
    const noteText = modalNoteDraft.trim();
    if (!noteText) {
      setModalStatus({ type: 'error', text: 'Please enter a note before saving.' });
      return;
    }
    setSavingModalNote(true);
    setModalStatus(null);
    try {
      const isEditingReview = !permissions.isAdmin && sheetMode === 'review';
      const res = await api.addRatingNote({
        user_id: row.user_id,
        rating_month: month,
        note: noteText,
        notify: !isEditingReview && notify
      });
      const created = res?.note;
      if (created) {
        setOverview(prev => {
          if (!prev) return prev;
          const nextRows = prev.rows.map(r => {
            if (Number(r.user_id) !== Number(row.user_id)) return r;
            if (isEditingReview) {
              const nextRevNotes = [created, ...(r.reviewerNotes || [])];
              return { ...r, reviewerNotes: nextRevNotes };
            }
            const nextNotes = [created, ...(r.notes || [])];
            return {
              ...r,
              notes: nextNotes,
              totalNotesCount: nextNotes.length,
              improvement_note: created.note
            };
          });
          return { ...prev, rows: nextRows };
        });
      }
      if (!isEditingReview && Number(row.user_id) === Number(user.id)) loadMyRatings();
      setModalNoteDraft('');
      markSaved(row.user_id);
      setModalStatus({
        type: 'success',
        text: !isEditingReview && notify
          ? `Added to history and notified ${row.name}.`
          : 'Note added to history.'
      });
    } catch (err) {
      setModalStatus({
        type: 'error',
        text: err.message || 'Could not save note. Please try again.'
      });
    } finally {
      setSavingModalNote(false);
    }
  };

  const handleToggleEOTM = async (row) => {
    if (!permissions.isAdmin) return;
    const nextVal = !row.is_employee_of_month;
    let eotmNote = row.eotm_note || '';
    if (nextVal && !eotmNote) {
      const input = window.prompt(`Optional shout-out note for ${row.name}:`, '');
      if (input === null) return;
      eotmNote = input.trim();
    }
    try {
      await api.toggleEmployeeOfTheMonth({
        user_id: row.user_id,
        rating_month: month,
        is_employee_of_month: nextVal,
        eotm_note: nextVal ? eotmNote : ''
      });
      setOverview(prev => {
        if (!prev) return prev;
        const nextRows = prev.rows.map(r =>
          Number(r.user_id) === Number(row.user_id)
            ? { ...r, is_employee_of_month: nextVal, eotm_note: nextVal ? eotmNote : '' }
            : r
        );
        return { ...prev, rows: nextRows, summary: recomputeSummary(nextRows, prev.criteria, prev.summary) };
      });
      window.dispatchEvent(new CustomEvent('eotm-updated'));
    } catch (err) {
      setError(err.message || 'Failed to update Employee of the Month');
    }
  };

  const handleSubmitConcern = async (e, row) => {
    e.preventDefault();
    if (!concernForm.reason.trim()) return;
    setSubmittingConcern(true);
    setError('');
    try {
      const created = await api.raiseRatingConcern({
        user_id: row.user_id,
        rating_month: month,
        criterion_id: concernForm.criterion_id ? Number(concernForm.criterion_id) : null,
        suggested_score: concernForm.suggested_score ? Number(concernForm.suggested_score) : null,
        reason: concernForm.reason.trim()
      });
      setConcernForm({ criterion_id: '', suggested_score: '', reason: '' });
      setOverview(prev => {
        if (!prev) return prev;
        const critName = created.criterion_id
          ? (prev.criteria || []).find(c => Number(c.id) === Number(created.criterion_id))?.name || null
          : null;
        const enriched = {
          ...created,
          raised_by_name: user.name || 'Reviewer',
          raised_by_role: user.role || '',
          criterion_name: critName
        };
        const nextRows = prev.rows.map(r => {
          if (Number(r.user_id) !== Number(row.user_id)) return r;
          const nextConcerns = [enriched, ...(r.concerns || [])];
          return {
            ...r,
            concerns: nextConcerns,
            openConcernsCount: nextConcerns.filter(c => c.status === 'open').length
          };
        });
        return { ...prev, rows: nextRows, summary: recomputeSummary(nextRows, prev.criteria, prev.summary) };
      });
    } catch (err) {
      setError(err.message || 'Failed to raise concern');
    } finally {
      setSubmittingConcern(false);
    }
  };

  const handleResolveConcern = async (concernId, action) => {
    setError('');
    try {
      const res = await api.resolveRatingConcern(concernId, {
        action,
        admin_reply: replyDrafts[concernId] || ''
      });
      setReplyDrafts(prev => ({ ...prev, [concernId]: '' }));
      const resolved = res?.concern;
      if (resolved && !(action === 'accept' && resolved.criterion_id && resolved.suggested_score)) {
        setOverview(prev => {
          if (!prev) return prev;
          const nextRows = prev.rows.map(r => {
            if (!(r.concerns || []).some(c => Number(c.id) === Number(concernId))) return r;
            const nextConcerns = r.concerns.map(c =>
              Number(c.id) === Number(concernId)
                ? { ...c, ...resolved, resolved_by_name: user.name || 'Admin' }
                : c
            );
            return {
              ...r,
              concerns: nextConcerns,
              openConcernsCount: nextConcerns.filter(c => c.status === 'open').length
            };
          });
          return { ...prev, rows: nextRows, summary: recomputeSummary(nextRows, prev.criteria, prev.summary) };
        });
      } else {
        await loadOverview(month);
      }
    } catch (err) {
      setError(err.message || 'Failed to resolve concern');
    }
  };

  const handleExportExcel = async () => {
    setExporting(true);
    setError('');
    try {
      await api.downloadRatingsExcel(month);
    } catch (err) {
      setError(err.message || 'Failed to export Excel');
    } finally {
      setExporting(false);
    }
  };

  // Parameters Modal (Admin only)
  const openCriteriaModal = async () => {
    try {
      const list = await api.getRatingCriteria(true);
      setAllCriteria(list || []);
      setShowCriteriaModal(true);
    } catch (err) {
      setError(err.message || 'Failed to load parameters');
    }
  };

  const handleAddCriterion = async (e) => {
    e.preventDefault();
    if (!newCrit.name.trim()) return;
    try {
      await api.createRatingCriterion({
        name: newCrit.name.trim(),
        description: newCrit.description.trim(),
        weightage: Number(newCrit.weightage) || 10,
        score_map: newCrit.score_map
      });
      setNewCrit({ name: '', description: '', weightage: 10, score_map: buildDefaultMap(10) });
      setAllCriteria(await api.getRatingCriteria(true));
      await loadOverview(month);
    } catch (err) {
      setError(err.message || 'Failed to add parameter');
    }
  };

  const handleUpdateCriterion = async (crit, patch) => {
    try {
      await api.updateRatingCriterion(crit.id, patch);
      setEditingCrit(null);
      setAllCriteria(await api.getRatingCriteria(true));
      await loadOverview(month);
    } catch (err) {
      setError(err.message || 'Failed to update parameter');
    }
  };

  const handleDeleteCriterion = async (crit) => {
    if (!window.confirm(`Delete parameter "${crit.name}"? All saved scores for it will be removed.`)) return;
    try {
      await api.deleteRatingCriterion(crit.id);
      setAllCriteria(await api.getRatingCriteria(true));
      await loadOverview(month);
    } catch (err) {
      setError(err.message || 'Failed to delete parameter');
    }
  };

  // Raters Modal (Admin only)
  const openRatersModal = async () => {
    try {
      setRatersList(await api.getRatingRaters());
      setShowRatersModal(true);
    } catch (err) {
      setError(err.message || 'Failed to load users');
    }
  };

  const handleToggleRater = async (emp) => {
    try {
      const updated = await api.updateRatingRater(emp.id, !emp.can_manage_ratings);
      setRatersList(prev => prev.map(u => u.id === emp.id ? { ...u, can_manage_ratings: updated.can_manage_ratings } : u));
    } catch (err) {
      setError(err.message || 'Failed to update rater permission');
    }
  };

  // Members Modal (Admin only — include/remove employees without losing history)
  const openMembersModal = async () => {
    try {
      setMembersList(await api.getRatingMembers());
      setShowMembersModal(true);
    } catch (err) {
      setError(err.message || 'Failed to load members');
    }
  };

  const handleToggleMember = async (emp) => {
    const nextVal = !emp.included_in_ratings;
    setMemberBusyMap(prev => ({ ...prev, [emp.id]: true }));
    setError('');
    try {
      const updated = await api.updateRatingMember(emp.id, nextVal);
      setMembersList(prev =>
        prev
          .map(u => u.id === emp.id ? { ...u, included_in_ratings: updated.included_in_ratings } : u)
          .sort((a, b) => Number(b.included_in_ratings) - Number(a.included_in_ratings) || a.name.localeCompare(b.name))
      );
      if (!nextVal) {
        // Instant in-place removal from sheet & summary (zero reload)
        setOverview(prev => {
          if (!prev) return prev;
          const nextRows = prev.rows.filter(r => Number(r.user_id) !== Number(emp.id));
          return { ...prev, rows: nextRows, summary: recomputeSummary(nextRows, prev.criteria, prev.summary) };
        });
        if (Number(activeRowUserId) === Number(emp.id)) setActiveRowUserId(null);
      } else {
        // Silently refresh so restored employee brings back all previous scores & notes
        await loadOverview(month);
      }
      window.dispatchEvent(new CustomEvent('eotm-updated'));
    } catch (err) {
      setError(err.message || 'Failed to update rating membership');
    } finally {
      setMemberBusyMap(prev => ({ ...prev, [emp.id]: false }));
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
        return r.name?.toLowerCase().includes(q) || r.role?.toLowerCase().includes(q) || r.department?.toLowerCase().includes(q);
      }
      return true;
    });
  }, [overview, roleFilter, search]);

  const rankedRows = useMemo(() => {
    return [...(overview?.rows || [])]
      .filter(r => r.totalPct !== null)
      .sort((a, b) => b.totalPct - a.totalPct);
  }, [overview]);

  const activeRow = useMemo(() => {
    if (!activeRowUserId || !overview?.rows) return null;
    return overview.rows.find(r => r.user_id === activeRowUserId) || null;
  }, [activeRowUserId, overview]);

  if (loading && !overview && !myData) {
    return (
      <div className="bg-white rounded-xl border border-gray-200 p-12 text-center shadow-sm">
        <Loader2 className="w-7 h-7 animate-spin text-amber-500 mx-auto mb-2" />
        <p className="text-sm text-gray-500">Loading ratings...</p>
      </div>
    );
  }

  const canSwitchScope = !isAdmin && permissions.canViewAll;

  // ── PERSONAL SCORECARD (Private — Official Admin Rating ONLY) ────────
  const renderMyRatings = () => {
    const history = myData?.history || [];
    const criteria = myData?.criteria || [];
    const activeEntry = history.find(h => h.rating_month === selectedMyMonth) || history[0] || null;
    const band = getPctMeta(activeEntry?.totalPct);

    return (
      <div className="space-y-4">
        <LowScoreWarningBanner lowStreak={myData?.lowStreak || 0} lowStreakMonths={myData?.lowStreakMonths || []} />

        <div className="bg-white border border-gray-200 rounded-xl p-4 shadow-sm flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-50 text-amber-600 border border-amber-200">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-gray-900">My Ratings</h2>
              <p className="text-xs text-gray-500">
                Private — visible only to you, Admin &amp; HR. Scale: <strong>1 (Highest)</strong> to <strong>5 (Lowest)</strong>.
              </p>
            </div>
          </div>
          {canSwitchScope && (
            <button type="button" onClick={() => setScope('team')} className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" /> Team Sheet
            </button>
          )}
        </div>

        {/* Always-visible 50% Minimum Performance Policy Notice */}
        {!permissions.isAdmin && permissions.includedInRatings === false ? (
          <div className="bg-white rounded-xl border border-gray-200 p-12 text-center shadow-sm">
            <Users className="w-10 h-10 text-gray-300 mx-auto mb-2" />
            <h3 className="text-sm font-semibold text-gray-800">Not Included in Monthly Ratings</h3>
            <p className="text-xs text-gray-500 max-w-sm mx-auto mt-1">
              Your profile is currently excluded from the monthly rating system. Contact Admin if this should be changed.
            </p>
          </div>
        ) : (
        <>
        <div className="px-4 py-3 rounded-xl bg-amber-50/70 border border-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <p className="text-xs text-amber-900 leading-relaxed">
            <strong>Performance Policy:</strong> Getting below <strong>50%</strong> for <strong>3 consecutive months</strong> means you may not be the right fit for the company — you must either improve next month or consider exploring new opportunities. <strong>A 4th consecutive month below 50% will not be tolerated.</strong>
          </p>
        </div>

        {history.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-200 p-12 text-center shadow-sm">
            <Award className="w-10 h-10 text-gray-300 mx-auto mb-2" />
            <h3 className="text-sm font-semibold text-gray-800">No Ratings Published Yet</h3>
            <p className="text-xs text-gray-500 max-w-sm mx-auto mt-1">
              Your monthly scores, total percentage, and improvement note from Admin will appear here.
            </p>
          </div>
        ) : (
          <>
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="px-5 py-4 bg-gray-50/70 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold text-gray-900">{activeEntry.monthLabel}</h3>
                    {activeEntry.is_employee_of_month && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                        <Trophy className="w-3 h-3 text-amber-600" /> Employee of the Month
                      </span>
                    )}
                    {activeEntry.is_top_performer && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <Sparkles className="w-3 h-3 text-emerald-600" /> Top Performer (&gt;80%)
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">Rated by {activeEntry.rated_by_name}</p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <div className="text-2xl font-bold text-gray-900 leading-none">
                      {activeEntry.totalPct !== null ? `${activeEntry.totalPct}%` : '—'}
                    </div>
                    <div className="text-[11px] text-gray-500 mt-0.5">
                      {activeEntry.earnedPoints !== null ? `${activeEntry.earnedPoints} / ${activeEntry.totalWeightage} pts` : 'Pending'}
                    </div>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${band.cls}`}>
                    {band.label}
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 border-b border-gray-200 text-gray-600">
                    <tr>
                      <th className="py-2.5 px-5 text-left font-semibold">Parameter</th>
                      <th className="py-2.5 px-3 text-center font-semibold">Weightage</th>
                      <th className="py-2.5 px-3 text-center font-semibold">Rating (1–5)</th>
                      <th className="py-2.5 px-5 text-right font-semibold">Points</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {criteria.map(c => {
                      const s = activeEntry.scores?.[c.id];
                      const pts = activeEntry.pointsMap?.[c.id];
                      const sm = SCORE_META[s];
                      return (
                        <tr key={c.id} className="hover:bg-gray-50/50">
                          <td className="py-3 px-5">
                            <div className="font-medium text-gray-900">{c.name}</div>
                            {c.description && <div className="text-[11px] text-gray-400">{c.description}</div>}
                          </td>
                          <td className="py-3 px-3 text-center text-gray-600">{c.weightage}%</td>
                          <td className="py-3 px-3 text-center">
                            {sm ? (
                              <span className={`inline-flex items-center px-2 py-0.5 rounded-full font-semibold border ${sm.soft}`}>
                                {s} • {sm.label}
                              </span>
                            ) : (
                              <span className="text-gray-300">—</span>
                            )}
                          </td>
                          <td className="py-3 px-5 text-right font-semibold text-gray-900">
                            {pts !== null && pts !== undefined ? `${pts} / ${c.weightage}` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="bg-gray-50 border-t border-gray-200 font-semibold text-gray-900">
                    <tr>
                      <td className="py-3 px-5">Total Score</td>
                      <td className="py-3 px-3 text-center">{activeEntry.totalWeightage}%</td>
                      <td className="py-3 px-3 text-center">{activeEntry.totalPct !== null ? `${activeEntry.totalPct}%` : '—'}</td>
                      <td className="py-3 px-5 text-right">
                        {activeEntry.earnedPoints !== null ? `${activeEntry.earnedPoints} / ${activeEntry.totalWeightage}` : '—'}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {((activeEntry.notes && activeEntry.notes.length > 0) || activeEntry.improvement_note) && (
                <div className="mx-5 my-4 p-3.5 rounded-lg bg-amber-50/70 border border-amber-200 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                    <p className="text-[11px] font-semibold text-amber-800">
                      Improvement Notes — {activeEntry.monthLabel || activeEntry.rating_month}
                      {activeEntry.notes?.length > 1 ? ` (${activeEntry.notes.length})` : ''}
                    </p>
                  </div>
                  <div className="space-y-2">
                    {(activeEntry.notes && activeEntry.notes.length > 0 ? activeEntry.notes : [{ id: 'legacy', note: activeEntry.improvement_note, author_name: activeEntry.rated_by_name, created_at: activeEntry.updated_at }]).map(n => (
                      <div key={n.id} className="bg-white/80 rounded-md border border-amber-200/70 px-3 py-2">
                        <div className="flex items-center justify-between gap-2 text-[10px] text-amber-800/80 mb-0.5">
                          <span className="font-semibold">{n.author_name || 'Admin'}</span>
                          <span>{formatNoteDate(n.created_at)}</span>
                        </div>
                        <p className="text-xs text-gray-800 leading-relaxed whitespace-pre-wrap">{n.note}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
              <h3 className="text-xs font-semibold text-gray-600 mb-2.5">Monthly History</h3>
              <div className="flex flex-wrap gap-2">
                {[...history].reverse().map(h => {
                  const hb = getPctMeta(h.totalPct);
                  const isSel = h.rating_month === activeEntry.rating_month;
                  return (
                    <button
                      key={h.rating_month}
                      type="button"
                      onClick={() => setSelectedMyMonth(h.rating_month)}
                      className={`px-3 py-2 rounded-lg border text-left transition-all cursor-pointer min-w-[104px] ${
                        isSel ? 'border-amber-400 bg-amber-50/60' : 'border-gray-200 bg-white hover:bg-gray-50'
                      }`}
                    >
                      <div className="text-[10px] text-gray-500">{h.rating_month}</div>
                      <div className="text-sm font-bold text-gray-900">{h.totalPct !== null ? `${h.totalPct}%` : '—'}</div>
                      <div className="h-1 bg-gray-100 rounded-full overflow-hidden mt-1">
                        <div className={`h-full rounded-full ${hb.bar}`} style={{ width: `${hb.pctWidth}%` }} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
        </>
        )}
      </div>
    );
  };

  if (!permissions.canViewAll || scope === 'me') {
    return renderMyRatings();
  }

  // ── TEAM RATINGS SHEET (ADMIN / HR / AUTHORIZED REVIEWERS) ───────────
  const criteria = overview?.criteria || [];
  const summary = overview?.summary || {};
  const totalWeightage = overview?.totalWeightage || 100;
  const isEditingReview = !permissions.isAdmin && sheetMode === 'review';

  return (
    <div className="space-y-4">
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-medium flex items-center justify-between gap-2">
          <span className="flex items-center gap-2"><AlertTriangle className="w-4 h-4 shrink-0" />{error}</span>
          <button type="button" onClick={() => setError('')} className="text-red-400 hover:text-red-700 font-bold cursor-pointer">✕</button>
        </div>
      )}

      {/* Clean White Header Card (Matches DoneIt Native Theme) */}
      <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Award className="w-5 h-5 text-amber-500" />
              <h2 className="text-base font-bold text-gray-900">Variable Pay Ratings</h2>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200">
                {permissions.isAdmin ? 'Admin' : permissions.canManageRatings ? 'Reviewer' : 'HR View'}
              </span>
              <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${
                totalWeightage === 100 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}>
                Total: {totalWeightage}%
              </span>
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              Scale: 1 = Highest (full points) to 5 = Lowest.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {canSwitchScope && (
              <button type="button" onClick={() => setScope('me')} className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5">
                <Eye className="w-3.5 h-3.5" /> My Ratings
              </button>
            )}

            <div className="flex items-center bg-gray-50 rounded-lg p-0.5 border border-gray-200">
              <button type="button" onClick={() => setMonth(prev => shiftMonth(prev, -1))} className="p-1.5 hover:bg-white rounded text-gray-500 cursor-pointer" title="Previous month">
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <input
                type="month"
                value={month}
                onChange={(e) => e.target.value && setMonth(e.target.value)}
                className="bg-transparent text-xs font-semibold text-gray-700 px-1.5 py-1 focus:outline-none cursor-pointer"
              />
              {monthLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500 mr-1" />}
              <button type="button" onClick={() => setMonth(prev => shiftMonth(prev, 1))} className="p-1.5 hover:bg-white rounded text-gray-500 cursor-pointer" title="Next month">
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {permissions.isAdmin && (
              <>
                <button type="button" onClick={openCriteriaModal} className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5">
                  <Settings2 className="w-3.5 h-3.5 text-gray-500" /> Parameters
                </button>
                <button type="button" onClick={openMembersModal} className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5">
                  <UserMinus className="w-3.5 h-3.5 text-gray-500" /> Members
                </button>
                <button type="button" onClick={openRatersModal} className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-gray-500" /> Raters
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleExportExcel}
              disabled={exporting}
              className="btn-amber text-xs py-1.5 px-3 flex items-center gap-1.5 disabled:opacity-50"
            >
              {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              Excel
            </button>
          </div>
        </div>

        {/* Scale Legend + Mode Tabs */}
        <div className="pt-2.5 border-t border-gray-100 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap text-[11px] text-gray-500">
            {[1, 2, 3, 4, 5].map(n => (
              <span key={n} className="inline-flex items-center gap-1">
                <span className={`w-4 h-4 rounded text-[10px] font-bold inline-flex items-center justify-center ${SCORE_META[n].pill}`}>{n}</span>
                <span>{SCORE_META[n].label}</span>
              </span>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {!permissions.isAdmin && permissions.canManageRatings && (
              <div className="flex items-center gap-0.5 bg-gray-100 p-0.5 rounded-lg">
                <button
                  type="button"
                  onClick={() => setSheetMode('official')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                    sheetMode === 'official' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  Admin Ratings
                </button>
                <button
                  type="button"
                  onClick={() => setSheetMode('review')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                    sheetMode === 'review' ? 'bg-white text-amber-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  My Review
                </button>
              </div>
            )}

            <div className="flex items-center gap-0.5 bg-gray-100 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setViewMode('sheet')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1 cursor-pointer ${
                  viewMode === 'sheet' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" /> Sheet
              </button>
              <button
                type="button"
                onClick={() => setViewMode('insights')}
                className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1 cursor-pointer ${
                  viewMode === 'insights' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" /> Insights
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Subtle Native Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 shadow-sm">
          <div className="text-[11px] text-gray-500">Rated ({formatMonth(month)})</div>
          <div className="text-lg font-bold text-gray-900 mt-0.5">
            {summary.ratedCount || 0} <span className="text-xs font-normal text-gray-400">/ {summary.totalEmployees || 0}</span>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 shadow-sm">
          <div className="text-[11px] text-gray-500">Team Average</div>
          <div className="text-lg font-bold text-gray-900 mt-0.5">
            {summary.teamAvgPct !== null && summary.teamAvgPct !== undefined ? `${summary.teamAvgPct}%` : '—'}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 shadow-sm">
          <div className="text-[11px] text-gray-500 flex items-center gap-1">
            <Trophy className="w-3.5 h-3.5 text-amber-500" /> Employee of the Month
          </div>
          <div className="text-sm font-semibold text-gray-900 mt-0.5 truncate" title={(summary.eotmWinners || []).map(w => w.name).join(', ')}>
            {summary.eotmWinners?.length > 0 ? summary.eotmWinners.map(w => w.name).join(', ') : 'None selected'}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 px-4 py-3 shadow-sm">
          <div className="text-[11px] text-gray-500">Alerts &amp; Concerns</div>
          <div className="flex items-center gap-2 mt-0.5 text-xs font-semibold">
            <span className={summary.below50TwoMonthsCount > 0 ? 'text-red-600' : 'text-gray-600'}>
              {summary.below50TwoMonthsCount || 0} below 50% (3m+)
            </span>
            <span className="text-gray-300">|</span>
            <span className={summary.totalOpenConcerns > 0 ? 'text-amber-700' : 'text-gray-600'}>
              {summary.totalOpenConcerns || 0} open
            </span>
          </div>
        </div>
      </div>

      {isEditingReview && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50/70 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
          <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span>
            <strong>My Review:</strong> Saved under your name separately for comparison and discussion.
          </span>
        </div>
      )}

      {viewMode === 'sheet' && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search employee or role..."
              className="input-field pl-8 py-1.5 text-xs"
            />
          </div>
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="input-field w-auto py-1.5 text-xs cursor-pointer"
          >
            <option value="">All Roles</option>
            {uniqueRoles.map(r => (
              <option key={r} value={r}>{formatRole(r)}</option>
            ))}
          </select>
        </div>
      )}

      {/* ── CLEAN NATIVE SHEET TABLE (Single Sticky Column, Zero Overlap) ─ */}
      {viewMode === 'sheet' && (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto" onScroll={hideHoverTip}>
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200 text-gray-600">
                  <th className="py-3 px-4 text-left font-semibold sticky left-0 z-20 bg-gray-50 min-w-[195px] border-r border-gray-200">
                    Employee
                  </th>
                  {criteria.map(c => (
                    <th
                      key={c.id}
                      onMouseEnter={(e) => showHoverTip(e, c.name, `${c.weightage}%`, c.description || '')}
                      onMouseLeave={hideHoverTip}
                      className="py-2.5 px-2 text-center font-semibold min-w-[138px] cursor-default hover:bg-gray-100/80 transition-colors"
                    >
                      <div className="text-gray-700 leading-tight">{getShortParamName(c.name)}</div>
                      <span className="inline-block mt-0.5 text-[10px] font-medium px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 border border-amber-200/70">
                        {c.weightage}%
                      </span>
                    </th>
                  ))}
                  <th className="py-2.5 px-3 text-center font-semibold min-w-[92px] border-l border-gray-200 bg-gray-50">
                    Total
                    <div className="text-[10px] font-normal text-gray-400">/{totalWeightage} pts</div>
                  </th>
                  <th className="py-2.5 px-3 text-center font-semibold min-w-[120px] border-l border-gray-200 bg-gray-50">
                    Note &amp; Review
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filteredRows.map((row, idx) => {
                  const isSelf = Number(row.user_id) === Number(user.id);
                  const canEditRow = isEditingReview ? row.canSubmitReview : row.canEditOfficial;
                  const activeScores = isEditingReview ? (row.myReview?.scores || {}) : (row.scores || {});
                  const activePointsMap = isEditingReview ? (row.myReview?.pointsMap || {}) : (row.pointsMap || {});
                  const activeEarned = isEditingReview ? (row.myReview?.earnedPoints ?? null) : row.earnedPoints;
                  const activePct = isEditingReview ? (row.myReview?.totalPct ?? null) : row.totalPct;
                  const band = getPctMeta(activePct);
                  const hasNote = isEditingReview
                    ? (row.reviewerNotes?.some(n => Number(n.author_id) === Number(user.id)) || !!row.myReview?.improvement_note)
                    : ((row.notes?.length || 0) > 0 || !!row.improvement_note);
                  const noteCount = isEditingReview
                    ? (row.reviewerNotes || []).filter(n => Number(n.author_id) === Number(user.id)).length
                    : (row.notes?.length || (row.improvement_note ? 1 : 0));

                  return (
                    <tr key={row.user_id} className="group hover:bg-gray-50/70 transition-colors">
                      {/* Single Sticky Employee Column (includes index cleanly) */}
                      <td className="py-3 px-4 sticky left-0 z-10 bg-white group-hover:bg-gray-50 border-r border-gray-200">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[11px] text-gray-400 w-4 shrink-0">{idx + 1}.</span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  onMouseEnter={(e) => showHoverTip(e, row.name, formatRole(row.role), row.department || '')}
                                  onMouseLeave={hideHoverTip}
                                  className="font-semibold text-gray-900 truncate max-w-[115px]"
                                >
                                  {row.name}
                                </span>
                                {isSelf && (
                                  <span className="text-[9px] font-semibold px-1 py-0.2 rounded bg-amber-50 text-amber-700 border border-amber-200">You</span>
                                )}
                                {row.is_active === false && (
                                  <span className="text-[9px] font-semibold px-1 py-0.2 rounded bg-gray-100 text-gray-500 border border-gray-200">Left</span>
                                )}
                              </div>
                              <div className="text-[10px] text-gray-400 uppercase truncate">{formatRole(row.role)}</div>
                              {row.targetSummary?.count > 0 && (
                                <span
                                  title={`Monthly Target Achievement (${row.targetSummary.achievedCount}/${row.targetSummary.count} hit) — guide only`}
                                  className={`inline-flex items-center gap-0.5 mt-0.5 mr-1 text-[9px] font-semibold px-1.5 py-0.2 rounded border ${
                                    row.targetSummary.weightedPct >= 100
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                      : row.targetSummary.weightedPct >= 70
                                      ? 'bg-blue-50 text-blue-700 border-blue-200'
                                      : 'bg-amber-50 text-amber-800 border-amber-200'
                                  }`}
                                >
                                  🎯 {row.targetSummary.weightedPct}% ({row.targetSummary.achievedCount}/{row.targetSummary.count})
                                </span>
                              )}
                              {!isEditingReview && row.totalPct !== null && row.totalPct > 80 && (
                                <span className="inline-flex items-center gap-0.5 mt-0.5 mr-1 text-[9px] font-semibold px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <Sparkles className="w-2.5 h-2.5" /> Top Performer
                                </span>
                              )}
                              {!isEditingReview && row.lowStreak >= 3 && (
                                <span className="inline-flex items-center gap-0.5 mt-0.5 text-[9px] font-semibold px-1.5 py-0.2 rounded bg-red-50 text-red-700 border border-red-200">
                                  <AlertTriangle className="w-2.5 h-2.5" /> {row.lowStreak}m &lt;50%
                                </span>
                              )}
                            </div>
                          </div>

                          {permissions.isAdmin && (
                            <button
                              type="button"
                              onClick={() => handleToggleEOTM(row)}
                              title={row.is_employee_of_month ? 'Remove Employee of the Month' : 'Mark as Employee of the Month'}
                              className={`p-1 rounded-md border transition-colors cursor-pointer shrink-0 ${
                                row.is_employee_of_month
                                  ? 'bg-amber-500 text-white border-amber-500'
                                  : 'bg-white text-gray-300 border-gray-200 hover:text-amber-500 hover:border-amber-300'
                              }`}
                            >
                              <Trophy className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {!permissions.isAdmin && row.is_employee_of_month && (
                            <Trophy className="w-3.5 h-3.5 text-amber-500 shrink-0" title="Employee of the Month" />
                          )}
                        </div>
                      </td>

                      {criteria.map(c => {
                        const s = activeScores[c.id];
                        const pts = activePointsMap[c.id];
                        return (
                          <td key={c.id} className="py-2.5 px-1.5 text-center">
                            <div className="inline-flex items-center gap-0.5">
                              {[1, 2, 3, 4, 5].map(n => {
                                const active = Number(s) === n;
                                return (
                                  <button
                                    key={n}
                                    type="button"
                                    disabled={!canEditRow}
                                    onClick={() => handleScoreClick(row, c.id, n)}
                                    title={`${n} = ${SCORE_META[n].label} (${c.score_map?.[n] ?? ''} pts)`}
                                    className={`w-6 h-6 rounded text-[11px] font-semibold border transition-colors ${
                                      active ? SCORE_META[n].pill : SCORE_META[n].idle
                                    } ${canEditRow ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}
                                  >
                                    {n}
                                  </button>
                                );
                              })}
                            </div>
                            <div className="text-[10px] text-gray-400 mt-0.5">
                              {pts !== null && pts !== undefined ? `${pts} pts` : '—'}
                            </div>
                          </td>
                        );
                      })}

                      <td className="py-2.5 px-2 text-center border-l border-gray-100">
                        <div className="flex items-center justify-center gap-1">
                          <span className={`px-2 py-0.5 rounded-full font-semibold border text-[11px] ${band.cls}`}>
                            {activePct !== null ? `${activePct}%` : '—'}
                          </span>
                          {savingMap[row.user_id] && <Loader2 className="w-3 h-3 animate-spin text-amber-500" />}
                          {savedMap[row.user_id] && !savingMap[row.user_id] && <Check className="w-3 h-3 text-emerald-600" />}
                        </div>
                        <div className="text-[10px] text-gray-400 mt-0.5">
                          {activeEarned !== null ? `${activeEarned}/${totalWeightage}` : 'Pending'}
                        </div>
                      </td>

                      {/* Clean Single Action Button (Opens Note + Concerns Drawer — zero clipped text!) */}
                      <td className="py-2.5 px-3 text-center border-l border-gray-100">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openRowModal(row, 'note')}
                            title={hasNote ? 'View / Edit Improvement Note' : 'Add Improvement Note'}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                              hasNote
                                ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                                : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50 hover:text-gray-700'
                            }`}
                          >
                            <Edit2 className="w-3 h-3" />
                            <span>{noteCount > 0 ? `Note (${noteCount})` : 'Note'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openRowModal(row, 'concerns')}
                            title="View reviews & raise concern"
                            className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                              row.openConcernsCount > 0
                                ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                                : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50 hover:text-gray-700'
                            }`}
                          >
                            <MessageSquare className="w-3 h-3" />
                            <span>{row.openConcernsCount > 0 ? row.openConcernsCount : (row.reviewerRatings?.length || 0)}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-gray-50 border-t border-gray-200 font-semibold text-gray-700">
                  <td className="py-2.5 px-4 sticky left-0 z-10 bg-gray-50 border-r border-gray-200 text-[11px] uppercase tracking-wide">
                    Team Average
                  </td>
                  {criteria.map((c, idx) => {
                    const ca = summary.criteriaAverages?.[idx];
                    return (
                      <td key={c.id} className="py-2.5 px-2 text-center text-[11px]">
                        {ca?.avgPts !== null && ca?.avgPts !== undefined ? `${ca.avgPts} / ${c.weightage}` : '—'}
                      </td>
                    );
                  })}
                  <td className="py-2.5 px-2 text-center text-xs border-l border-gray-200 text-gray-900">
                    {summary.teamAvgPct !== null && summary.teamAvgPct !== undefined ? `${summary.teamAvgPct}%` : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-center text-[10px] font-normal text-gray-400 border-l border-gray-200">
                    1 = Best • 5 = Lowest
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* ── INSIGHTS VIEW ──────────────────────────────────────────────── */}
      {viewMode === 'insights' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-sm space-y-3">
            <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
              <Award className="w-4 h-4 text-amber-500" />
              Ranking — {formatMonth(month)}
            </h3>
            {rankedRows.length === 0 ? (
              <p className="text-xs text-gray-400 italic py-8 text-center">No ratings entered yet.</p>
            ) : (
              <div className="space-y-3">
                {rankedRows.map((r, i) => {
                  const b = getPctMeta(r.totalPct);
                  return (
                    <div key={r.user_id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-5 h-5 rounded-full bg-gray-100 text-gray-600 text-[10px] font-semibold flex items-center justify-center shrink-0">
                            {i + 1}
                          </span>
                          <span className="font-semibold text-gray-900 truncate">{r.name}</span>
                          {r.is_employee_of_month && <Trophy className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
                          {r.lowStreak >= 3 && <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0" />}
                        </div>
                        <span className={`px-2 py-0.5 rounded-full font-semibold text-[11px] border ${b.cls}`}>
                          {r.totalPct}% ({r.earnedPoints} pts)
                        </span>
                      </div>
                      <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                        <div className={`h-full rounded-full ${b.bar}`} style={{ width: `${b.pctWidth}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-sm space-y-3">
            <h3 className="text-sm font-semibold text-gray-900">Average Points by Parameter</h3>
            <div className="space-y-3">
              {(summary.criteriaAverages || []).map(ca => {
                const pct = ca.avgPts !== null && ca.weightage > 0 ? Math.round((ca.avgPts / ca.weightage) * 100) : 0;
                const b = getPctMeta(ca.avgPts !== null ? pct : null);
                return (
                  <div key={ca.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-medium text-gray-700 truncate">{ca.name}</span>
                      <span className="font-semibold text-gray-900 shrink-0">
                        {ca.avgPts !== null ? `${ca.avgPts} / ${ca.weightage} pts` : '—'}
                      </span>
                    </div>
                    <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                      <div className={`h-full rounded-full ${b.bar}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Stored Monthly Top Performers (>80%) History */}
          <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-sm space-y-3 lg:col-span-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-emerald-600" />
                Top Performers History (&gt;80%)
              </h3>
              <span className="text-[11px] text-gray-500">
                Automatically saved for every month when an employee scores above 80%
              </span>
            </div>

            {topPerformersHistory.length === 0 ? (
              <p className="text-xs text-gray-400 italic py-4 text-center">No monthly Top Performers recorded yet.</p>
            ) : (
              <div className="space-y-3">
                {topPerformersHistory.map(group => (
                  <div key={group.month} className="p-3 rounded-lg bg-gray-50 border border-gray-200/80 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-gray-800">{group.monthLabel}</span>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                        {group.performers.length} Top Performer{group.performers.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {group.performers.map(p => (
                        <div
                          key={`${group.month}-${p.user_id}`}
                          className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-gray-200 text-xs"
                        >
                          <span className="font-semibold text-gray-900">{p.name}</span>
                          <span className="text-[10px] text-gray-400 uppercase">{formatRole(p.role)}</span>
                          <span className="text-[11px] font-bold text-emerald-700">{p.total_pct}%</span>
                          {p.is_employee_of_month && <Trophy className="w-3 h-3 text-amber-500" title="Employee of the Month" />}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── MODAL: NOTE, SEPARATE REVIEWS & CONCERNS ───────────────────── */}
      {activeRow && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50" onClick={() => setActiveRowUserId(null)}>
          <div className="bg-white rounded-xl max-w-2xl w-full shadow-xl border border-gray-200 overflow-hidden max-h-[88vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-gray-900 text-sm">{activeRow.name} — {formatMonth(month)}</h3>
                <p className="text-xs text-gray-500">
                  {formatRole(activeRow.role)} • Score: <strong>{activeRow.totalPct !== null ? `${activeRow.totalPct}% (${activeRow.earnedPoints}/${totalWeightage} pts)` : 'Not Rated'}</strong>
                </p>
              </div>
              <button type="button" onClick={() => setActiveRowUserId(null)} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Sub-Tabs */}
            <div className="px-5 pt-3 border-b border-gray-100 flex gap-2">
              <button
                type="button"
                onClick={() => { setModalTab('note'); setModalStatus(null); }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-t-lg border-b-2 transition-colors cursor-pointer ${
                  modalTab === 'note' ? 'border-amber-500 text-amber-700' : 'border-transparent text-gray-500 hover:text-gray-700'
                }`}
              >
                Improvement Note
              </button>
              <button
                type="button"
                onClick={() => { setModalTab('concerns'); setModalStatus(null); }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-t-lg border-b-2 transition-colors cursor-pointer ${
                  modalTab === 'concerns' ? 'border-amber-500 text-amber-700' : 'border-transparent text-gray-500 hover:text-gray-700'
                }`}
              >
                Concerns &amp; Reviews ({activeRow.concerns?.length || 0})
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {modalTab === 'note' && (
                <div className="space-y-3">
                  <p className="text-xs text-gray-500">
                    {isEditingReview
                      ? 'Your private review note for this employee.'
                      : 'Private one-liner visible only to this employee, Admin, and HR.'}
                  </p>
                  {(isEditingReview ? activeRow.canSubmitReview : activeRow.canEditOfficial) && (
                    <>
                      <textarea
                        rows={2}
                        value={modalNoteDraft}
                        onChange={(e) => { setModalNoteDraft(e.target.value); if (modalStatus) setModalStatus(null); }}
                        placeholder={`Add a new note for ${formatMonth(month)} (previous notes are kept in history)...`}
                        className="input-field text-xs"
                      />
                      {modalStatus && (
                        <div className={`flex items-center gap-2 text-xs px-3 py-2 rounded-lg border ${
                          modalStatus.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                        }`}>
                          {modalStatus.type === 'success'
                            ? <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                            : <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />}
                          <span>{modalStatus.text}</span>
                        </div>
                      )}
                      <div className="flex items-center justify-end gap-2">
                        {!isEditingReview ? (
                          <button
                            type="button"
                            disabled={savingModalNote || !modalNoteDraft.trim()}
                            onClick={() => handleSaveModalNote(activeRow, true)}
                            className="btn-amber text-xs py-1.5 px-4 flex items-center gap-1.5 disabled:opacity-50"
                          >
                            {savingModalNote ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5" />}
                            {savingModalNote ? 'Saving & Notifying...' : 'Save & Notify'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={savingModalNote || !modalNoteDraft.trim()}
                            onClick={() => handleSaveModalNote(activeRow, false)}
                            className="btn-amber text-xs py-1.5 px-4 flex items-center gap-1.5 disabled:opacity-50"
                          >
                            {savingModalNote && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            {savingModalNote ? 'Saving...' : 'Save Review Note'}
                          </button>
                        )}
                      </div>
                    </>
                  )}

                  {/* Timestamped Monthly Note History */}
                  {(() => {
                    const historyNotes = isEditingReview
                      ? (activeRow.reviewerNotes || []).filter(n => Number(n.author_id) === Number(user.id))
                      : (activeRow.notes && activeRow.notes.length > 0
                          ? activeRow.notes
                          : (activeRow.improvement_note
                              ? [{ id: 'legacy', note: activeRow.improvement_note, author_name: activeRow.rated_by_name || 'Admin', created_at: activeRow.updated_at }]
                              : []));
                    return (
                      <div className="pt-3 border-t border-gray-100 space-y-2">
                        <div className="text-[11px] font-semibold text-gray-600">
                          Note History — {formatMonth(month)} ({historyNotes.length})
                        </div>
                        {historyNotes.length === 0 ? (
                          <p className="text-xs text-gray-400 italic py-2">No notes added for this month yet.</p>
                        ) : (
                          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                            {historyNotes.map(n => (
                              <div key={n.id} className="p-3 rounded-lg bg-gray-50 border border-gray-200 text-xs space-y-1">
                                <div className="flex items-center justify-between gap-2 text-[10px] text-gray-500">
                                  <span className="font-semibold text-gray-700">{n.author_name || 'Admin'}</span>
                                  <span>{formatNoteDate(n.created_at)}</span>
                                </div>
                                <p className="text-gray-800 whitespace-pre-wrap leading-relaxed">{n.note}</p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {modalTab === 'concerns' && (
                <div className="space-y-4">
                  {/* Side-by-side comparison */}
                  <div className="border border-gray-200 rounded-lg overflow-hidden">
                    <div className="bg-gray-50 px-3 py-2 text-[11px] font-semibold text-gray-600 border-b border-gray-200">
                      Ratings Comparison
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-gray-50/50 border-b border-gray-100 text-gray-500">
                          <tr>
                            <th className="py-2 px-3 text-left font-medium">Parameter</th>
                            <th className="py-2 px-2 text-center font-semibold text-gray-700">Admin</th>
                            {(activeRow.reviewerRatings || []).map(rv => (
                              <th key={rv.rated_by} className="py-2 px-2 text-center font-medium text-blue-700">
                                {rv.rated_by_name}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {criteria.map(c => (
                            <tr key={c.id}>
                              <td className="py-1.5 px-3 text-gray-700">{getShortParamName(c.name)} ({c.weightage}%)</td>
                              <td className="py-1.5 px-2 text-center font-semibold text-gray-900">
                                {activeRow.scores[c.id] ? `${activeRow.scores[c.id]} (${activeRow.pointsMap[c.id]})` : '—'}
                              </td>
                              {(activeRow.reviewerRatings || []).map(rv => (
                                <td key={rv.rated_by} className="py-1.5 px-2 text-center text-blue-700">
                                  {rv.scores[c.id] ? `${rv.scores[c.id]} (${rv.pointsMap[c.id]})` : '—'}
                                </td>
                              ))}
                            </tr>
                          ))}
                          <tr className="bg-gray-50 font-semibold">
                            <td className="py-2 px-3">Total %</td>
                            <td className="py-2 px-2 text-center">{activeRow.totalPct !== null ? `${activeRow.totalPct}%` : '—'}</td>
                            {(activeRow.reviewerRatings || []).map(rv => (
                              <td key={rv.rated_by} className="py-2 px-2 text-center text-blue-700">
                                {rv.totalPct !== null ? `${rv.totalPct}%` : '—'}
                              </td>
                            ))}
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Reviewer Notes History */}
                  {(() => {
                    const revHistory = (activeRow.reviewerNotes && activeRow.reviewerNotes.length > 0)
                      ? activeRow.reviewerNotes
                      : (activeRow.reviewerRatings || [])
                          .filter(rv => rv.improvement_note?.trim())
                          .map(rv => ({
                            id: `rev-${rv.rated_by}`,
                            author_name: rv.rated_by_name,
                            author_role: rv.rated_by_role,
                            note: rv.improvement_note,
                            created_at: rv.updated_at
                          }));
                    if (revHistory.length === 0) return null;
                    return (
                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold text-gray-600">Reviewer Notes ({revHistory.length})</div>
                        {revHistory.map(rv => (
                          <div key={rv.id} className="p-2.5 rounded-lg bg-blue-50/60 border border-blue-200/70 text-xs text-gray-700">
                            <div className="flex items-center justify-between gap-2 text-[10px] text-blue-700/80">
                              <span>
                                <strong className="text-blue-900">{rv.author_name}</strong>
                                {rv.author_role ? ` (${formatRole(rv.author_role)})` : ''}
                              </span>
                              <span>{formatNoteDate(rv.created_at)}</span>
                            </div>
                            <p className="mt-1 text-gray-700 whitespace-pre-wrap">{rv.note}</p>
                          </div>
                        ))}
                      </div>
                    );
                  })()}

                  {/* Raise Concern Form */}
                  {activeRow.canRaiseConcern && (
                    <form onSubmit={(e) => handleSubmitConcern(e, activeRow)} className="p-3.5 bg-gray-50 border border-gray-200 rounded-lg space-y-2.5 text-xs">
                      <div className="font-semibold text-gray-800">Raise a Concern / Suggest Change</div>
                      <p className="text-[11px] text-gray-500">
                        Admin will review your concern and suggestion.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select
                          value={concernForm.criterion_id}
                          onChange={(e) => setConcernForm({ ...concernForm, criterion_id: e.target.value })}
                          className="input-field py-1.5 text-xs"
                        >
                          <option value="">General / Overall</option>
                          {criteria.map(c => (
                            <option key={c.id} value={c.id}>{getShortParamName(c.name)} (Admin: {activeRow.scores[c.id] || '—'})</option>
                          ))}
                        </select>
                        <select
                          value={concernForm.suggested_score}
                          onChange={(e) => setConcernForm({ ...concernForm, suggested_score: e.target.value })}
                          className="input-field py-1.5 text-xs"
                        >
                          <option value="">Suggested Score</option>
                          {[1, 2, 3, 4, 5].map(n => (
                            <option key={n} value={n}>{n} — {SCORE_META[n].label}</option>
                          ))}
                        </select>
                      </div>
                      <textarea
                        rows={2}
                        required
                        value={concernForm.reason}
                        onChange={(e) => setConcernForm({ ...concernForm, reason: e.target.value })}
                        placeholder="Reason for disagreement or suggestion..."
                        className="input-field text-xs"
                      />
                      <button type="submit" disabled={submittingConcern} className="btn-amber text-xs py-1.5 px-3 disabled:opacity-50">
                        {submittingConcern ? 'Submitting...' : 'Submit Concern'}
                      </button>
                    </form>
                  )}

                  {/* Concerns List */}
                  <div className="space-y-2">
                    {(!activeRow.concerns || activeRow.concerns.length === 0) ? (
                      <p className="text-xs text-gray-400 italic py-2">No concerns raised this month.</p>
                    ) : (
                      activeRow.concerns.map(con => (
                        <div key={con.id} className="p-3 rounded-lg border border-gray-200 bg-white text-xs space-y-2">
                          <div className="flex items-start justify-between gap-2 flex-wrap">
                            <div className="text-gray-700">
                              <span className="font-semibold text-gray-900">{con.raised_by_name}</span>
                              <span> • {con.criterion_name ? getShortParamName(con.criterion_name) : 'Overall'}</span>
                              {(con.admin_score !== null || con.suggested_score !== null) && (
                                <span className="ml-2 text-[11px] text-gray-500">
                                  (Admin: {con.admin_score ?? '—'} → Suggested: {con.suggested_score ?? '—'})
                                </span>
                              )}
                            </div>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border ${
                              con.status === 'open' ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : con.status === 'accepted' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-gray-100 text-gray-600 border-gray-200'
                            }`}>
                              {con.status}
                            </span>
                          </div>
                          <p className="text-gray-700">{con.reason}</p>
                          {con.admin_reply && (
                            <p className="text-[11px] text-gray-500 bg-gray-50 px-2.5 py-1.5 rounded border border-gray-100">
                              <strong>Admin:</strong> {con.admin_reply}
                            </p>
                          )}
                          {permissions.isAdmin && con.status === 'open' && (
                            <div className="flex flex-col sm:flex-row gap-2 pt-1">
                              <input
                                type="text"
                                value={replyDrafts[con.id] || ''}
                                onChange={(e) => setReplyDrafts(prev => ({ ...prev, [con.id]: e.target.value }))}
                                placeholder="Optional reply..."
                                className="input-field py-1 text-xs flex-1"
                              />
                              <button
                                type="button"
                                onClick={() => handleResolveConcern(con.id, 'accept')}
                                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg inline-flex items-center gap-1 cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" /> Accept
                              </button>
                              <button
                                type="button"
                                onClick={() => handleResolveConcern(con.id, 'dismiss')}
                                className="btn-primary py-1 px-2.5 text-xs inline-flex items-center gap-1"
                              >
                                <XCircle className="w-3.5 h-3.5" /> Dismiss
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL: PARAMETERS & WEIGHTAGE (Admin Only) ─────────────────── */}
      {showCriteriaModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50" onClick={() => setShowCriteriaModal(false)}>
          <div className="bg-white rounded-xl max-w-2xl w-full shadow-xl border border-gray-200 overflow-hidden max-h-[88vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900 text-sm">Variable Pay Parameters</h3>
                <p className="text-xs text-gray-500">
                  Active Total: <strong className={allCriteria.filter(c => c.is_active).reduce((s, c) => s + Number(c.weightage || 0), 0) === 100 ? 'text-emerald-700' : 'text-amber-700'}>
                    {allCriteria.filter(c => c.is_active).reduce((s, c) => s + Number(c.weightage || 0), 0)}%
                  </strong>
                </p>
              </div>
              <button type="button" onClick={() => setShowCriteriaModal(false)} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              <form onSubmit={handleAddCriterion} className="p-3.5 bg-gray-50 border border-gray-200 rounded-lg space-y-2 text-xs">
                <div className="font-semibold text-gray-800">Add Parameter</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input type="text" required value={newCrit.name} onChange={(e) => setNewCrit({ ...newCrit, name: e.target.value })} placeholder="Parameter name..." className="input-field py-1.5 text-xs sm:col-span-2" />
                  <input
                    type="number" min="1" max="100" value={newCrit.weightage}
                    onChange={(e) => {
                      const w = Number(e.target.value) || 10;
                      setNewCrit({ ...newCrit, weightage: w, score_map: buildDefaultMap(w) });
                    }}
                    className="input-field py-1.5 text-xs font-semibold"
                  />
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {[1, 2, 3, 4, 5].map(n => (
                    <div key={n}>
                      <label className="block text-[10px] text-gray-500 text-center">Score {n}</label>
                      <input type="number" min="0" value={newCrit.score_map[n] ?? 0} onChange={(e) => setNewCrit({ ...newCrit, score_map: { ...newCrit.score_map, [n]: Number(e.target.value) || 0 } })} className="input-field py-1 text-center text-xs font-semibold" />
                    </div>
                  ))}
                </div>
                <button type="submit" className="btn-amber text-xs py-1.5 px-3 inline-flex items-center gap-1">
                  <Plus className="w-3.5 h-3.5" /> Add
                </button>
              </form>

              <div className="divide-y divide-gray-100 border border-gray-200 rounded-lg overflow-hidden">
                {allCriteria.map(crit => (
                  <div key={crit.id} className="p-3 bg-white text-xs">
                    {editingCrit?.id === crit.id ? (
                      <div className="space-y-2">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input type="text" value={editingCrit.name} onChange={(e) => setEditingCrit({ ...editingCrit, name: e.target.value })} className="input-field py-1 text-xs sm:col-span-2" />
                          <input type="number" min="1" max="100" value={editingCrit.weightage} onChange={(e) => setEditingCrit({ ...editingCrit, weightage: Number(e.target.value) || 10 })} className="input-field py-1 text-xs font-semibold" />
                        </div>
                        <div className="grid grid-cols-5 gap-1.5">
                          {[1, 2, 3, 4, 5].map(n => (
                            <div key={n}>
                              <label className="block text-[10px] text-gray-500 text-center">Score {n}</label>
                              <input type="number" min="0" value={editingCrit.score_map?.[n] ?? 0} onChange={(e) => setEditingCrit({ ...editingCrit, score_map: { ...editingCrit.score_map, [n]: Number(e.target.value) || 0 } })} className="input-field py-1 text-center text-xs font-semibold" />
                            </div>
                          ))}
                        </div>
                        <div className="flex gap-1.5">
                          <button type="button" onClick={() => handleUpdateCriterion(crit, { name: editingCrit.name, weightage: editingCrit.weightage, score_map: editingCrit.score_map })} className="btn-amber py-1 px-2.5 text-xs">Save</button>
                          <button type="button" onClick={() => setEditingCrit(null)} className="btn-primary py-1 px-2.5 text-xs">Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className={`font-semibold ${crit.is_active ? 'text-gray-900' : 'text-gray-400 line-through'}`}>
                            {crit.name} <span className="text-amber-700">({crit.weightage}%)</span>
                          </div>
                          <div className="text-[10px] text-gray-400 mt-0.5 font-mono">
                            {[1, 2, 3, 4, 5].map(n => `${n}→${crit.score_map?.[n] ?? 0}`).join('  |  ')}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleUpdateCriterion(crit, { is_active: !crit.is_active })}
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
                              crit.is_active ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-gray-100 text-gray-500 border-gray-200'
                            }`}
                          >
                            {crit.is_active ? 'Active' : 'Hidden'}
                          </button>
                          <button type="button" onClick={() => setEditingCrit({ ...crit })} className="p-1 text-gray-400 hover:text-amber-600 cursor-pointer"><Edit2 className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => handleDeleteCriterion(crit)} className="p-1 text-gray-400 hover:text-red-600 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL: MANAGE RATING MEMBERS (Add / Remove — Admin Only) ───── */}
      {showMembersModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50" onClick={() => setShowMembersModal(false)}>
          <div className="bg-white rounded-xl max-w-lg w-full shadow-xl border border-gray-200 overflow-hidden max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-gray-900 text-sm">Manage Rating Members</h3>
                <p className="text-xs text-gray-500">Add or remove employees from ratings &amp; Excel reports. Past scores and notes are always kept safe.</p>
              </div>
              <button type="button" onClick={() => setShowMembersModal(false)} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 overflow-y-auto">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input type="text" value={memberSearch} onChange={(e) => setMemberSearch(e.target.value)} placeholder="Search employee or role..." className="input-field pl-8 py-1.5 text-xs" />
                </div>
                <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    {membersList.filter(u => u.included_in_ratings).length} Included
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200">
                    {membersList.filter(u => !u.included_in_ratings).length} Removed
                  </span>
                </div>
              </div>
              <div className="divide-y divide-gray-100 border border-gray-200 rounded-lg overflow-hidden">
                {membersList
                  .filter(u => !memberSearch.trim() || u.name.toLowerCase().includes(memberSearch.trim().toLowerCase()) || (u.role || '').toLowerCase().includes(memberSearch.trim().toLowerCase()))
                  .map(emp => {
                    const isBusy = !!memberBusyMap[emp.id];
                    const included = !!emp.included_in_ratings;
                    return (
                      <div key={emp.id} className={`p-3 flex items-center justify-between gap-3 ${included ? 'bg-white hover:bg-gray-50' : 'bg-gray-50/70 hover:bg-gray-100/70'}`}>
                        <div className="min-w-0">
                          <div className={`text-xs font-semibold truncate ${included ? 'text-gray-900' : 'text-gray-500'}`}>
                            {emp.name}
                          </div>
                          <div className="text-[10px] text-gray-500 uppercase truncate">
                            {formatRole(emp.role)}
                            {emp.ratings_count > 0 ? ` • ${emp.ratings_count} saved month${emp.ratings_count > 1 ? 's' : ''}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleToggleMember(emp)}
                          className={`px-3 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer inline-flex items-center gap-1 shrink-0 disabled:opacity-50 ${
                            included
                              ? 'bg-white text-red-600 border-red-200 hover:bg-red-50'
                              : 'bg-amber-500 text-white border-amber-500 hover:bg-amber-600'
                          }`}
                        >
                          {isBusy ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : included ? (
                            <UserMinus className="w-3 h-3" />
                          ) : (
                            <UserPlus className="w-3 h-3" />
                          )}
                          {included ? 'Remove' : 'Add Back'}
                        </button>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL: DELEGATE REVIEWER ACCESS (Admin Only) ───────────────── */}
      {showRatersModal && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50" onClick={() => setShowRatersModal(false)}>
          <div className="bg-white rounded-xl max-w-lg w-full shadow-xl border border-gray-200 overflow-hidden max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900 text-sm">Delegate Reviewer Access</h3>
                <p className="text-xs text-gray-500">Reviewers submit separate ratings &amp; concerns. They never overwrite Admin.</p>
              </div>
              <button type="button" onClick={() => setShowRatersModal(false)} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 overflow-y-auto">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input type="text" value={raterSearch} onChange={(e) => setRaterSearch(e.target.value)} placeholder="Search user..." className="input-field pl-8 py-1.5 text-xs" />
              </div>
              <div className="divide-y divide-gray-100 border border-gray-200 rounded-lg overflow-hidden">
                {ratersList
                  .filter(u => !raterSearch.trim() || u.name.toLowerCase().includes(raterSearch.trim().toLowerCase()) || u.role.toLowerCase().includes(raterSearch.trim().toLowerCase()))
                  .map(emp => (
                    <div key={emp.id} className="p-3 flex items-center justify-between gap-3 bg-white hover:bg-gray-50">
                      <div>
                        <div className="text-xs font-semibold text-gray-900">{emp.name}</div>
                        <div className="text-[10px] text-gray-500 uppercase">
                          {formatRole(emp.role)} {emp.role === 'hr' ? '• View & Concerns by default' : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleRater(emp)}
                        className={`px-3 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                          emp.can_manage_ratings ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        {emp.can_manage_ratings ? 'Reviewer: ON' : 'Reviewer: OFF'}
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Fixed Upward Hover Popover (DoneIt light theme, never clipped) */}
      {hoveredTip && (
        <div
          style={{
            position: 'fixed',
            left: `${hoveredTip.x}px`,
            top: `${hoveredTip.y}px`,
            transform: 'translate(-50%, -100%)'
          }}
          className="z-50 pointer-events-none max-w-[260px] bg-white border border-gray-200 rounded-lg shadow-lg px-3 py-2 text-left"
        >
          <div className="flex items-start justify-between gap-2">
            <span className="text-xs font-semibold text-gray-900 leading-snug">{hoveredTip.title}</span>
            {hoveredTip.badge && (
              <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 border border-amber-200/70 shrink-0">
                {hoveredTip.badge}
              </span>
            )}
          </div>
          {hoveredTip.subtitle && (
            <p className="text-[11px] text-gray-500 mt-1 leading-snug">{hoveredTip.subtitle}</p>
          )}
        </div>
      )}
    </div>
  );
}
