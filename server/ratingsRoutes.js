import { Router } from 'express';
import ExcelJS from 'exceljs';

const MONTH_RE = /^\d{4}-\d{2}$/;

const getCurrentRatingMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

const getPrevRatingMonth = (monthStr) => {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const formatRatingMonthLabel = (monthStr) => {
  if (!MONTH_RE.test(monthStr)) return monthStr;
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
};

const getExcelColLetter = (colNumber) => {
  let num = colNumber;
  let letter = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    num = Math.floor((num - 1) / 26);
  }
  return letter;
};

const buildDefaultScoreMap = (weightage) => {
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

const normalizeScoreMap = (scoreMap, weightage) => {
  const fallback = buildDefaultScoreMap(weightage);
  let raw = scoreMap;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { raw = null; }
  }
  if (!raw || typeof raw !== 'object') return fallback;
  const out = {};
  for (let s = 1; s <= 5; s++) {
    const v = Number(raw[s] ?? raw[String(s)]);
    out[s] = Number.isFinite(v) && v >= 0 ? v : fallback[s];
  }
  return out;
};

const computeWeightedResult = (scoresObj, criteria) => {
  let earnedPoints = 0;
  let scoredWeightage = 0;
  let totalWeightage = 0;
  let filledCount = 0;
  const pointsMap = {};

  for (const c of criteria) {
    const w = Number(c.weightage) || 0;
    totalWeightage += w;
    const score = Number(scoresObj?.[c.id]);
    if (score >= 1 && score <= 5) {
      const sMap = normalizeScoreMap(c.score_map, w);
      const pts = Number(sMap[score] ?? 0);
      pointsMap[c.id] = pts;
      earnedPoints += pts;
      scoredWeightage += w;
      filledCount++;
    } else {
      pointsMap[c.id] = null;
    }
  }

  if (filledCount === 0) {
    return {
      pointsMap,
      earnedPoints: null,
      scoredWeightage: 0,
      totalWeightage,
      totalPct: null,
      filledCount: 0,
      avgScore: null
    };
  }

  const rawVals = Object.values(scoresObj || {}).map(Number).filter(v => v >= 1 && v <= 5);
  const avgScore = rawVals.length > 0
    ? Math.round((rawVals.reduce((a, b) => a + b, 0) / rawVals.length) * 10) / 10
    : null;

  // Percentage against total active weightage (so partial entries don't inflate to 100%, or if all filled equals exact %)
  const totalPct = totalWeightage > 0
    ? Math.round((earnedPoints / totalWeightage) * 1000) / 10
    : null;

  return {
    pointsMap,
    earnedPoints: Math.round(earnedPoints * 10) / 10,
    scoredWeightage,
    totalWeightage,
    totalPct,
    filledCount,
    avgScore
  };
};

const getPctBandLabel = (pct) => {
  if (pct === null || pct === undefined || isNaN(pct)) return 'Not Rated';
  if (pct >= 85) return 'Excellent';
  if (pct >= 70) return 'Good';
  if (pct >= 50) return 'Needs Focus';
  return 'Below 50% (Critical)';
};

const computeLowStreakFromHistory = (monthPctEntriesDesc, upToMonth = null) => {
  // monthPctEntriesDesc: [{ month: '2026-12', pct: 44 }, ...] sorted DESC by month
  const eligible = monthPctEntriesDesc
    .filter(e => e.pct !== null && (!upToMonth || e.month <= upToMonth))
    .sort((a, b) => b.month.localeCompare(a.month));

  const streakMonths = [];
  for (const e of eligible) {
    if (e.pct < 50) {
      // Ensure months are consecutive calendar months when streak already started
      if (streakMonths.length > 0) {
        const expectedPrev = getPrevRatingMonth(streakMonths[streakMonths.length - 1].month);
        if (e.month !== expectedPrev) break;
      }
      streakMonths.push({ month: e.month, monthLabel: formatRatingMonthLabel(e.month), pct: e.pct });
    } else {
      break;
    }
  }
  return {
    lowStreak: streakMonths.length,
    lowStreakMonths: streakMonths.reverse()
  };
};

export function createRatingsRouter({ db, auth, adminOnly, createNotification }) {
  const router = Router();

  const getRatingRoleFlags = async (user) => {
    const isAdmin = user.role === 'admin';
    const isHR = user.role === 'hr';
    let canManageRatings = isAdmin;
    let includedInRatings = !isAdmin;
    if (!isAdmin) {
      const { rows } = await db.query(
        'SELECT COALESCE(can_manage_ratings, false) AS can_manage_ratings, COALESCE(included_in_ratings, true) AS included_in_ratings FROM users WHERE id = $1',
        [user.id]
      );
      canManageRatings = !!rows[0]?.can_manage_ratings;
      includedInRatings = rows[0]?.included_in_ratings !== false;
    }
    const canViewAll = isAdmin || isHR || canManageRatings;
    return { isAdmin, isHR, canManageRatings, canViewAll, includedInRatings };
  };

  const fetchActiveCriteria = async () => {
    const { rows } = await db.query(
      'SELECT id, name, description, weightage, score_map, sort_order, is_active FROM rating_criteria WHERE is_active = true ORDER BY sort_order ASC, id ASC'
    );
    return rows.map(c => ({
      ...c,
      weightage: Number(c.weightage) || 0,
      score_map: normalizeScoreMap(c.score_map, c.weightage)
    }));
  };

  // Persist total_pct & is_top_performer (>80%) directly on employee_monthly_ratings
  const syncRatingTotalAndTopPerformer = async (ratingId, executor = db) => {
    const { rows: critRows } = await executor.query(
      'SELECT id, weightage, score_map FROM rating_criteria WHERE is_active = true'
    );
    const activeCriteria = critRows.map(c => ({
      ...c,
      weightage: Number(c.weightage) || 0,
      score_map: normalizeScoreMap(c.score_map, c.weightage)
    }));
    const { rows: scoreRows } = await executor.query(
      'SELECT criterion_id, score FROM employee_monthly_rating_scores WHERE rating_id = $1',
      [ratingId]
    );
    const scoreMap = {};
    for (const s of scoreRows) scoreMap[s.criterion_id] = Number(s.score);
    const calc = computeWeightedResult(scoreMap, activeCriteria);
    const isTop = calc.totalPct !== null && calc.totalPct > 80;
    await executor.query(
      'UPDATE employee_monthly_ratings SET total_pct = $1, is_top_performer = $2 WHERE id = $3',
      [calc.totalPct, isTop, ratingId]
    );
    return { calc, isTopPerformer: isTop };
  };

  const buildRatingsOverviewData = async (month, requestingUser, flags) => {
    const prevMonth = getPrevRatingMonth(month);
    const criteria = await fetchActiveCriteria();
    const activeCriterionIds = new Set(criteria.map(c => Number(c.id)));
    const totalWeightage = criteria.reduce((sum, c) => sum + c.weightage, 0);

    const { rows: employees } = await db.query(
      `SELECT id, name, email, role, department,
              COALESCE(can_manage_ratings, false) AS can_manage_ratings,
              COALESCE(is_active, true) AS is_active
       FROM users
       WHERE role != 'admin'
         AND COALESCE(included_in_ratings, true) = TRUE
         AND (
           COALESCE(is_active, true) = TRUE
           OR EXISTS (
             SELECT 1 FROM employee_monthly_ratings r
             WHERE r.user_id = users.id AND r.rating_month = $1 AND r.is_official = TRUE
           )
         )
       ORDER BY COALESCE(is_active, true) DESC, name ASC`,
      [month]
    );

    // Fetch ALL official ratings up to target month (for streak calculation + current/prev comparison)
    const { rows: officialRatings } = await db.query(
      `SELECT r.id, r.user_id, r.rating_month, r.improvement_note, r.rated_by,
              r.is_employee_of_month, r.eotm_note, r.updated_at, u.name AS rated_by_name
       FROM employee_monthly_ratings r
       LEFT JOIN users u ON r.rated_by = u.id
       WHERE r.is_official = TRUE AND r.rating_month <= $1
       ORDER BY r.rating_month DESC`,
      [month]
    );

    // Fetch ALL reviewer (non-official) ratings for the selected month
    const { rows: reviewerRatings } = await db.query(
      `SELECT r.id, r.user_id, r.rating_month, r.improvement_note, r.rated_by, r.updated_at,
              u.name AS rated_by_name, u.role AS rated_by_role
       FROM employee_monthly_ratings r
       LEFT JOIN users u ON r.rated_by = u.id
       WHERE r.is_official = FALSE AND r.rating_month = $1
       ORDER BY r.updated_at DESC`,
      [month]
    );

    const allRatingIds = [
      ...officialRatings.map(r => r.id),
      ...reviewerRatings.map(r => r.id)
    ];

    const scoresByRatingId = {};
    if (allRatingIds.length > 0) {
      const { rows: scoreRows } = await db.query(
        'SELECT rating_id, criterion_id, score FROM employee_monthly_rating_scores WHERE rating_id = ANY($1::int[])',
        [allRatingIds]
      );
      for (const s of scoreRows) {
        if (!activeCriterionIds.has(Number(s.criterion_id))) continue;
        if (!scoresByRatingId[s.rating_id]) scoresByRatingId[s.rating_id] = {};
        scoresByRatingId[s.rating_id][s.criterion_id] = Number(s.score);
      }
    }

    // Group official ratings by user
    const officialCurrByUser = {};
    const officialPrevByUser = {};
    const officialHistoryByUser = {};
    for (const r of officialRatings) {
      const scores = scoresByRatingId[r.id] || {};
      const calc = computeWeightedResult(scores, criteria);
      if (!officialHistoryByUser[r.user_id]) officialHistoryByUser[r.user_id] = [];
      officialHistoryByUser[r.user_id].push({ month: r.rating_month, pct: calc.totalPct });

      if (r.rating_month === month) {
        officialCurrByUser[r.user_id] = { ...r, scores, calc };
      } else if (r.rating_month === prevMonth) {
        officialPrevByUser[r.user_id] = { ...r, scores, calc };
      }
    }

    // Group reviewer ratings by user
    const reviewersByUser = {};
    for (const r of reviewerRatings) {
      const scores = scoresByRatingId[r.id] || {};
      const calc = computeWeightedResult(scores, criteria);
      if (!reviewersByUser[r.user_id]) reviewersByUser[r.user_id] = [];
      reviewersByUser[r.user_id].push({
        rating_id: r.id,
        rated_by: r.rated_by,
        rated_by_name: r.rated_by_name || 'Reviewer',
        rated_by_role: r.rated_by_role || '',
        scores,
        pointsMap: calc.pointsMap,
        earnedPoints: calc.earnedPoints,
        totalPct: calc.totalPct,
        improvement_note: r.improvement_note || '',
        updated_at: r.updated_at
      });
    }

    // Fetch concerns for the selected month
    const { rows: concernRows } = await db.query(
      `SELECT rc.*,
              u.name AS raised_by_name, u.role AS raised_by_role,
              res_u.name AS resolved_by_name,
              c.name AS criterion_name
       FROM rating_concerns rc
       LEFT JOIN users u ON rc.raised_by = u.id
       LEFT JOIN users res_u ON rc.resolved_by = res_u.id
       LEFT JOIN rating_criteria c ON rc.criterion_id = c.id
       WHERE rc.rating_month = $1
       ORDER BY CASE rc.status WHEN 'open' THEN 1 ELSE 2 END, rc.created_at DESC`,
      [month]
    );

    const concernsByUser = {};
    for (const c of concernRows) {
      if (!concernsByUser[c.user_id]) concernsByUser[c.user_id] = [];
      concernsByUser[c.user_id].push(c);
    }

    // Fetch note history for the selected month (both primary & reviewer notes)
    const { rows: noteRows } = await db.query(
      `SELECT rn.id, rn.user_id, rn.rating_month, rn.note, rn.author_id,
              rn.is_official, rn.created_at,
              u.name AS author_name, u.role AS author_role
       FROM rating_notes rn
       LEFT JOIN users u ON rn.author_id = u.id
       WHERE rn.rating_month = $1
       ORDER BY rn.created_at DESC, rn.id DESC`,
      [month]
    );
    const notesByUser = {};
    const revNotesByUser = {};
    for (const n of noteRows) {
      if (n.is_official) {
        if (!notesByUser[n.user_id]) notesByUser[n.user_id] = [];
        notesByUser[n.user_id].push(n);
      } else {
        if (!revNotesByUser[n.user_id]) revNotesByUser[n.user_id] = [];
        revNotesByUser[n.user_id].push(n);
      }
    }

    // Read-only monthly target achievement guide (never overwrites 1–5 ratings)
    const { rows: targetRows } = await db.query(
      `SELECT user_id, target_value, actual_value, weightage, status
       FROM employee_monthly_targets
       WHERE target_month = $1`,
      [month]
    );
    const targetsByUser = {};
    for (const t of targetRows) {
      if (!targetsByUser[t.user_id]) targetsByUser[t.user_id] = [];
      targetsByUser[t.user_id].push(t);
    }

    const rows = employees.map(emp => {
      const empTargets = targetsByUser[emp.id] || [];
      let targetSummary = null;
      if (empTargets.length > 0) {
        let wSum = 0;
        let wTot = 0;
        let hitCount = 0;
        for (const t of empTargets) {
          const tv = Number(t.target_value) || 0;
          const av = Number(t.actual_value) || 0;
          const pct = tv > 0 ? Math.max(0, (av / tv) * 100) : 0;
          const w = Math.max(0, Number(t.weightage) || 0);
          wSum += Math.min(100, pct) * w;
          wTot += w;
          if (pct >= 100 || t.status === 'achieved') hitCount++;
        }
        const weightedPct = wTot > 0
          ? Math.round((wSum / wTot) * 10) / 10
          : Math.round((empTargets.reduce((s, t) => {
              const tv = Number(t.target_value) || 0;
              return s + Math.min(100, tv > 0 ? ((Number(t.actual_value) || 0) / tv) * 100 : 0);
            }, 0) / empTargets.length) * 10) / 10;
        targetSummary = { count: empTargets.length, weightedPct, achievedCount: hitCount };
      }
      const curr = officialCurrByUser[emp.id];
      const prev = officialPrevByUser[emp.id];
      const myReview = (reviewersByUser[emp.id] || []).find(rv => Number(rv.rated_by) === Number(requestingUser.id)) || null;
      const concerns = concernsByUser[emp.id] || [];
      const openConcernsCount = concerns.filter(c => c.status === 'open').length;
      const { lowStreak, lowStreakMonths } = computeLowStreakFromHistory(officialHistoryByUser[emp.id] || [], month);

      return {
        user_id: emp.id,
        name: emp.name,
        email: emp.email,
        role: emp.role,
        department: emp.department || 'General',
        can_manage_ratings: !!emp.can_manage_ratings,
        // Official Admin Rating
        rating_id: curr?.id || null,
        scores: curr?.scores || {},
        pointsMap: curr?.calc.pointsMap || {},
        earnedPoints: curr ? curr.calc.earnedPoints : null,
        totalWeightage,
        totalPct: curr ? curr.calc.totalPct : null,
        avgScore: curr ? curr.calc.avgScore : null,
        prevPct: prev ? prev.calc.totalPct : null,
        band: getPctBandLabel(curr ? curr.calc.totalPct : null),
        improvement_note: curr?.improvement_note || '',
        notes: notesByUser[emp.id] || [],
        reviewerNotes: revNotesByUser[emp.id] || [],
        totalNotesCount: (notesByUser[emp.id] || []).length,
        is_employee_of_month: !!curr?.is_employee_of_month,
        is_top_performer: !!(curr && curr.calc.totalPct !== null && curr.calc.totalPct > 80),
        eotm_note: curr?.eotm_note || '',
        rated_by_name: curr?.rated_by_name || null,
        updated_at: curr?.updated_at || null,
        // Separate reviewer ratings (never override Admin)
        reviewerRatings: reviewersByUser[emp.id] || [],
        myReview,
        // Concerns / disagreements
        concerns,
        openConcernsCount,
        // Warning streak (<50% consecutive months)
        lowStreak,
        lowStreakMonths,
        // Read-only monthly target guide (separate from manual 1–5 rating)
        targetSummary,
        // Permissions for current user on this row
        canEditOfficial: flags.isAdmin,
        canSubmitReview: !flags.isAdmin && flags.canManageRatings && Number(emp.id) !== Number(requestingUser.id),
        canRaiseConcern: (flags.isHR || flags.canManageRatings) && Number(emp.id) !== Number(requestingUser.id)
      };
    });

    const ratedRows = rows.filter(r => r.totalPct !== null);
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
    const totalOpenConcerns = concernRows.filter(c => c.status === 'open').length;

    const criteriaAverages = criteria.map(c => {
      const vals = rows.map(r => r.pointsMap[c.id]).filter(v => v !== null && v !== undefined);
      const scoreVals = rows.map(r => r.scores[c.id]).filter(v => v >= 1 && v <= 5);
      const avgPts = vals.length > 0 ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
      const avgScore = scoreVals.length > 0 ? Math.round((scoreVals.reduce((a, b) => a + b, 0) / scoreVals.length) * 10) / 10 : null;
      return { id: c.id, name: c.name, weightage: c.weightage, avgPts, avgScore, count: vals.length };
    });

    return {
      month,
      prevMonth,
      monthLabel: formatRatingMonthLabel(month),
      totalWeightage,
      criteria,
      rows,
      summary: {
        totalEmployees: rows.length,
        ratedCount: ratedRows.length,
        teamAvgPct,
        teamBand: getPctBandLabel(teamAvgPct),
        eotmWinners,
        topPerformers,
        below50TwoMonthsCount,
        totalOpenConcerns,
        criteriaAverages
      }
    };
  };

  // ── PUBLIC (AUTH): Employee of the Month Celebration Banner ──────────
  router.get('/employee-of-the-month', auth, async (req, res) => {
    try {
      let targetMonth = MONTH_RE.test(req.query.month || '') ? req.query.month : null;
      if (!targetMonth) {
        const { rows: latestRows } = await db.query(
          `SELECT r.rating_month
           FROM employee_monthly_ratings r
           JOIN users u ON u.id = r.user_id
           WHERE r.is_official = TRUE AND r.is_employee_of_month = TRUE
             AND u.role != 'admin' AND COALESCE(u.included_in_ratings, true) = TRUE
             AND COALESCE(u.is_active, true) = TRUE
           ORDER BY r.rating_month DESC LIMIT 1`
        );
        targetMonth = latestRows[0]?.rating_month || null;
      }

      if (!targetMonth) {
        return res.json({ month: null, monthLabel: '', winners: [] });
      }

      const { rows: winners } = await db.query(
        `SELECT u.id AS user_id, u.name, u.role, u.department, COALESCE(r.eotm_note, '') AS eotm_note
         FROM employee_monthly_ratings r
         JOIN users u ON u.id = r.user_id
         WHERE r.is_official = TRUE AND r.is_employee_of_month = TRUE AND r.rating_month = $1
           AND u.role != 'admin' AND COALESCE(u.included_in_ratings, true) = TRUE
           AND COALESCE(u.is_active, true) = TRUE
         ORDER BY u.name ASC`,
        [targetMonth]
      );

      res.json({
        month: targetMonth,
        monthLabel: formatRatingMonthLabel(targetMonth),
        winners
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── TOP PERFORMERS (>80% STORED MONTHLY HISTORY — Admin/HR/Reviewers) ──
  router.get('/top-performers', auth, async (req, res) => {
    try {
      const flags = await getRatingRoleFlags(req.user);
      if (!flags.canViewAll) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      const filterMonth = MONTH_RE.test(req.query.month || '') ? req.query.month : null;
      const params = [];
      let monthSql = '';
      if (filterMonth) {
        params.push(filterMonth);
        monthSql = ` AND r.rating_month = $1`;
      }
      const { rows } = await db.query(
        `SELECT r.rating_month, r.user_id, u.name, u.role, u.department,
                r.total_pct, r.is_employee_of_month
         FROM employee_monthly_ratings r
         JOIN users u ON u.id = r.user_id
         WHERE r.is_official = TRUE
           AND r.is_top_performer = TRUE
           AND u.role != 'admin'
           AND COALESCE(u.included_in_ratings, true) = TRUE${monthSql}
         ORDER BY r.rating_month DESC, r.total_pct DESC, u.name ASC`,
        params
      );

      const byMonth = {};
      for (const row of rows) {
        if (!byMonth[row.rating_month]) byMonth[row.rating_month] = [];
        byMonth[row.rating_month].push({
          user_id: row.user_id,
          name: row.name,
          role: row.role,
          department: row.department || 'General',
          total_pct: row.total_pct !== null ? Number(row.total_pct) : null,
          is_employee_of_month: !!row.is_employee_of_month
        });
      }

      const history = Object.keys(byMonth)
        .sort((a, b) => b.localeCompare(a))
        .map(m => ({
          month: m,
          monthLabel: formatRatingMonthLabel(m),
          performers: byMonth[m]
        }));

      res.json({ history });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── CRITERIA CRUD ────────────────────────────────────────────────────
  router.get('/criteria', auth, async (req, res) => {
    try {
      const includeInactive = req.query.include_inactive === 'true' && req.user.role === 'admin';
      const { rows } = await db.query(
        includeInactive
          ? 'SELECT * FROM rating_criteria ORDER BY sort_order ASC, id ASC'
          : 'SELECT * FROM rating_criteria WHERE is_active = true ORDER BY sort_order ASC, id ASC'
      );
      res.json(rows.map(c => ({
        ...c,
        weightage: Number(c.weightage) || 0,
        score_map: normalizeScoreMap(c.score_map, c.weightage)
      })));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/criteria', auth, adminOnly, async (req, res) => {
    try {
      const { name, description, weightage = 10, score_map } = req.body;
      if (!name || !name.trim()) return res.status(400).json({ error: 'Parameter name is required' });
      const w = Math.max(1, Math.min(100, Number(weightage) || 10));
      const normalizedMap = normalizeScoreMap(score_map, w);
      const { rows: maxRows } = await db.query('SELECT COALESCE(MAX(sort_order), 0)::int AS max_order FROM rating_criteria');
      const nextOrder = (maxRows[0]?.max_order || 0) + 1;

      const { rows } = await db.query(
        `INSERT INTO rating_criteria (name, description, weightage, score_map, sort_order, is_active, created_by)
         VALUES ($1, $2, $3, $4::jsonb, $5, true, $6) RETURNING *`,
        [name.trim(), (description || '').trim(), w, JSON.stringify(normalizedMap), nextOrder, req.user.id]
      );
      res.status(201).json({ ...rows[0], score_map: normalizeScoreMap(rows[0].score_map, w) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/criteria/:id', auth, adminOnly, async (req, res) => {
    try {
      const { id } = req.params;
      const { name, description, weightage, score_map, sort_order, is_active } = req.body;
      const { rows: existing } = await db.query('SELECT * FROM rating_criteria WHERE id = $1', [id]);
      if (existing.length === 0) return res.status(404).json({ error: 'Parameter not found' });

      const nextW = weightage !== undefined ? Math.max(1, Math.min(100, Number(weightage) || 10)) : Number(existing[0].weightage);
      const nextMap = score_map !== undefined ? normalizeScoreMap(score_map, nextW) : normalizeScoreMap(existing[0].score_map, nextW);

      const { rows } = await db.query(
        `UPDATE rating_criteria
         SET name = COALESCE($1, name),
             description = COALESCE($2, description),
             weightage = $3,
             score_map = $4::jsonb,
             sort_order = COALESCE($5, sort_order),
             is_active = COALESCE($6, is_active)
         WHERE id = $7 RETURNING *`,
        [
          name !== undefined ? name.trim() : null,
          description !== undefined ? description.trim() : null,
          nextW,
          JSON.stringify(nextMap),
          sort_order !== undefined ? Number(sort_order) : null,
          is_active !== undefined ? Boolean(is_active) : null,
          id
        ]
      );
      res.json({ ...rows[0], score_map: normalizeScoreMap(rows[0].score_map, nextW) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/criteria/:id', auth, adminOnly, async (req, res) => {
    try {
      const { id } = req.params;
      const { rowCount } = await db.query('DELETE FROM rating_criteria WHERE id = $1', [id]);
      if (rowCount === 0) return res.status(404).json({ error: 'Parameter not found' });
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── DELEGATED RATERS (Admin only) ────────────────────────────────────
  router.get('/raters', auth, adminOnly, async (req, res) => {
    try {
      const { rows } = await db.query(
        `SELECT id, name, email, role, department, COALESCE(can_manage_ratings, false) AS can_manage_ratings
         FROM users WHERE role != 'admin' AND COALESCE(is_active, true) = TRUE ORDER BY name ASC`
      );
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/raters/:userId', auth, adminOnly, async (req, res) => {
    try {
      const { userId } = req.params;
      const { can_manage_ratings } = req.body;
      const { rows } = await db.query(
        `UPDATE users SET can_manage_ratings = $1
         WHERE id = $2 AND role != 'admin'
         RETURNING id, name, email, role, department, can_manage_ratings`,
        [Boolean(can_manage_ratings), userId]
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Non-admin user not found' });
      res.json(rows[0]);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── INCLUDE / REMOVE MEMBERS FROM RATING SYSTEM (Admin only, zero data loss!) ──
  router.get('/members', auth, adminOnly, async (req, res) => {
    try {
      const { rows } = await db.query(
        `SELECT id, name, email, role, department,
                COALESCE(included_in_ratings, true) AS included_in_ratings,
                (SELECT COUNT(*)::int FROM employee_monthly_ratings r WHERE r.user_id = users.id AND r.is_official = TRUE) AS ratings_count
         FROM users
         WHERE role != 'admin' AND COALESCE(is_active, true) = TRUE
         ORDER BY COALESCE(included_in_ratings, true) DESC, name ASC`
      );
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/members/:userId', auth, adminOnly, async (req, res) => {
    try {
      const { userId } = req.params;
      const { included_in_ratings } = req.body;
      const { rows } = await db.query(
        `UPDATE users SET included_in_ratings = $1
         WHERE id = $2 AND role != 'admin'
         RETURNING id, name, email, role, department, COALESCE(included_in_ratings, true) AS included_in_ratings`,
        [Boolean(included_in_ratings), userId]
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Non-admin user not found' });
      res.json(rows[0]);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── MY PRIVATE RATINGS (Admin Official ONLY) ─────────────────────────
  router.get('/me', auth, async (req, res) => {
    try {
      const flags = await getRatingRoleFlags(req.user);
      const criteria = await fetchActiveCriteria();
      const activeIds = new Set(criteria.map(c => Number(c.id)));
      const totalWeightage = criteria.reduce((sum, c) => sum + c.weightage, 0);

      const { rows: myRatings } = await db.query(
        `SELECT r.id, r.rating_month, r.improvement_note, r.is_employee_of_month, r.eotm_note,
                r.updated_at, u.name AS rated_by_name
         FROM employee_monthly_ratings r
         LEFT JOIN users u ON r.rated_by = u.id
         WHERE r.user_id = $1 AND r.is_official = TRUE
         ORDER BY r.rating_month DESC`,
        [req.user.id]
      );

      const ratingIds = myRatings.map(r => r.id);
      const scoresByRatingId = {};
      if (ratingIds.length > 0) {
        const { rows: scoreRows } = await db.query(
          'SELECT rating_id, criterion_id, score FROM employee_monthly_rating_scores WHERE rating_id = ANY($1::int[])',
          [ratingIds]
        );
        for (const s of scoreRows) {
          if (!activeIds.has(Number(s.criterion_id))) continue;
          if (!scoresByRatingId[s.rating_id]) scoresByRatingId[s.rating_id] = {};
          scoresByRatingId[s.rating_id][s.criterion_id] = Number(s.score);
        }
      }

      const { rows: myNoteRows } = await db.query(
        `SELECT rn.id, rn.rating_month, rn.note, rn.author_id, rn.created_at,
                u.name AS author_name, u.role AS author_role
         FROM rating_notes rn
         LEFT JOIN users u ON rn.author_id = u.id
         WHERE rn.user_id = $1 AND rn.is_official = TRUE
         ORDER BY rn.created_at DESC, rn.id DESC`,
        [req.user.id]
      );
      const myNotesByMonth = {};
      for (const n of myNoteRows) {
        if (!myNotesByMonth[n.rating_month]) myNotesByMonth[n.rating_month] = [];
        myNotesByMonth[n.rating_month].push(n);
      }

      const history = myRatings.map(r => {
        const scores = scoresByRatingId[r.id] || {};
        const calc = computeWeightedResult(scores, criteria);
        const monthNotes = myNotesByMonth[r.rating_month] || [];
        return {
          id: r.id,
          rating_month: r.rating_month,
          monthLabel: formatRatingMonthLabel(r.rating_month),
          scores,
          pointsMap: calc.pointsMap,
          earnedPoints: calc.earnedPoints,
          totalWeightage: calc.totalWeightage,
          totalPct: calc.totalPct,
          avgScore: calc.avgScore,
          band: getPctBandLabel(calc.totalPct),
          improvement_note: monthNotes[0]?.note || r.improvement_note || '',
          notes: monthNotes,
          is_employee_of_month: !!r.is_employee_of_month,
          is_top_performer: calc.totalPct !== null && calc.totalPct > 80,
          eotm_note: r.eotm_note || '',
          rated_by_name: r.rated_by_name || 'Admin',
          updated_at: r.updated_at
        };
      });

      const { lowStreak, lowStreakMonths } = computeLowStreakFromHistory(
        history.map(h => ({ month: h.rating_month, pct: h.totalPct }))
      );

      res.json({
        permissions: flags,
        criteria,
        totalWeightage,
        history,
        lowStreak,
        lowStreakMonths
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── TEAM OVERVIEW (Admin, HR, or delegated raters only) ──────────────
  router.get('/overview', auth, async (req, res) => {
    try {
      const flags = await getRatingRoleFlags(req.user);
      if (!flags.canViewAll) {
        return res.status(403).json({ error: 'Access denied: Only Admin, HR, or authorized raters can view team ratings.' });
      }
      const month = MONTH_RE.test(req.query.month || '') ? req.query.month : getCurrentRatingMonth();
      const overview = await buildRatingsOverviewData(month, req.user, flags);
      res.json({ ...overview, permissions: flags });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── SAVE RATING ENTRY (Admin = Official; Delegated Rater = Separate Review!) ──
  router.put('/entry', auth, async (req, res) => {
    const client = await db.getClient();
    try {
      const flags = await getRatingRoleFlags(req.user);
      if (!flags.isAdmin && !flags.canManageRatings) {
        return res.status(403).json({ error: 'Access denied: Only Admin or authorized raters can submit ratings.' });
      }

      const { user_id, rating_month, scores = {}, improvement_note, notify = false } = req.body;
      const targetUserId = Number(user_id);
      if (!targetUserId || !MONTH_RE.test(rating_month || '')) {
        return res.status(400).json({ error: 'Valid user_id and rating_month (YYYY-MM) are required.' });
      }

      if (!flags.isAdmin && targetUserId === Number(req.user.id)) {
        return res.status(403).json({ error: 'You cannot rate yourself. Only Admin can rate you.' });
      }

      const { rows: targetRows } = await client.query('SELECT id, name, role FROM users WHERE id = $1', [targetUserId]);
      if (targetRows.length === 0) return res.status(404).json({ error: 'Employee not found.' });
      if (targetRows[0].role === 'admin') {
        return res.status(400).json({ error: 'Admin accounts are not part of employee ratings.' });
      }

      const isOfficial = flags.isAdmin;
      await client.query('BEGIN');

      let ratingRow;
      if (isOfficial) {
        const { rows: existingOff } = await client.query(
          'SELECT * FROM employee_monthly_ratings WHERE user_id = $1 AND rating_month = $2 AND is_official = TRUE',
          [targetUserId, rating_month]
        );
        if (existingOff.length > 0) {
          const { rows: upd } = await client.query(
            `UPDATE employee_monthly_ratings
             SET improvement_note = COALESCE($1, improvement_note),
                 rated_by = $2,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $3 RETURNING *`,
            [improvement_note !== undefined ? String(improvement_note).trim() : null, req.user.id, existingOff[0].id]
          );
          ratingRow = upd[0];
        } else {
          const { rows: ins } = await client.query(
            `INSERT INTO employee_monthly_ratings (user_id, rating_month, improvement_note, rated_by, is_official, updated_at)
             VALUES ($1, $2, $3, $4, TRUE, CURRENT_TIMESTAMP) RETURNING *`,
            [targetUserId, rating_month, String(improvement_note || '').trim(), req.user.id]
          );
          ratingRow = ins[0];
        }
      } else {
        // Delegated rater writes strictly to their OWN separate review row — Admin's official rating is NEVER touched!
        const { rows: existingRev } = await client.query(
          'SELECT * FROM employee_monthly_ratings WHERE user_id = $1 AND rating_month = $2 AND is_official = FALSE AND rated_by = $3',
          [targetUserId, rating_month, req.user.id]
        );
        if (existingRev.length > 0) {
          const { rows: upd } = await client.query(
            `UPDATE employee_monthly_ratings
             SET improvement_note = COALESCE($1, improvement_note),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2 RETURNING *`,
            [improvement_note !== undefined ? String(improvement_note).trim() : null, existingRev[0].id]
          );
          ratingRow = upd[0];
        } else {
          const { rows: ins } = await client.query(
            `INSERT INTO employee_monthly_ratings (user_id, rating_month, improvement_note, rated_by, is_official, updated_at)
             VALUES ($1, $2, $3, $4, FALSE, CURRENT_TIMESTAMP) RETURNING *`,
            [targetUserId, rating_month, String(improvement_note || '').trim(), req.user.id]
          );
          ratingRow = ins[0];
        }
      }

      const { rows: validCriteria } = await client.query('SELECT * FROM rating_criteria');
      const validIds = new Set(validCriteria.map(c => Number(c.id)));

      for (const [cidRaw, valRaw] of Object.entries(scores || {})) {
        const cid = Number(cidRaw);
        if (!validIds.has(cid)) continue;
        if (valRaw === null || valRaw === '' || valRaw === undefined) {
          await client.query(
            'DELETE FROM employee_monthly_rating_scores WHERE rating_id = $1 AND criterion_id = $2',
            [ratingRow.id, cid]
          );
        } else {
          const num = Number(valRaw);
          if (!Number.isInteger(num) || num < 1 || num > 5) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Each score must be an integer between 1 (Highest) and 5 (Lowest).' });
          }
          await client.query(
            `INSERT INTO employee_monthly_rating_scores (rating_id, criterion_id, score)
             VALUES ($1, $2, $3)
             ON CONFLICT (rating_id, criterion_id)
             DO UPDATE SET score = EXCLUDED.score`,
            [ratingRow.id, cid, num]
          );
        }
      }

      const activeCriteria = validCriteria.filter(c => c.is_active).map(c => ({
        ...c,
        weightage: Number(c.weightage) || 0,
        score_map: normalizeScoreMap(c.score_map, c.weightage)
      }));
      const { rows: savedScores } = await client.query(
        'SELECT criterion_id, score FROM employee_monthly_rating_scores WHERE rating_id = $1',
        [ratingRow.id]
      );
      const scoreMap = {};
      for (const s of savedScores) scoreMap[s.criterion_id] = Number(s.score);
      const calc = computeWeightedResult(scoreMap, activeCriteria);
      const isTopPerformer = calc.totalPct !== null && calc.totalPct > 80;
      await client.query(
        'UPDATE employee_monthly_ratings SET total_pct = $1, is_top_performer = $2 WHERE id = $3',
        [calc.totalPct, isTopPerformer, ratingRow.id]
      );
      await client.query('COMMIT');

      if (isOfficial && notify) {
        const noteTrim = ratingRow.improvement_note ? String(ratingRow.improvement_note).trim() : '';
        const notifMsg = noteTrim
          ? `Your rating for ${formatRatingMonthLabel(rating_month)} was updated${calc.totalPct !== null ? ` (${calc.totalPct}%)` : ''} — Note: "${noteTrim.length > 100 ? `${noteTrim.slice(0, 97)}…` : noteTrim}"`
          : `Your rating for ${formatRatingMonthLabel(rating_month)} has been updated${calc.totalPct !== null ? ` (${calc.totalPct}%)` : ''}.`;
        await createNotification(targetUserId, req.user.id, notifMsg);
      }

      res.json({
        success: true,
        is_official: isOfficial,
        rating_id: ratingRow.id,
        user_id: targetUserId,
        rating_month,
        scores: scoreMap,
        ...calc,
        is_top_performer: isTopPerformer,
        band: getPctBandLabel(calc.totalPct),
        improvement_note: ratingRow.improvement_note,
        updated_at: ratingRow.updated_at
      });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      res.status(500).json({ error: err.message });
    } finally {
      client.release();
    }
  });

  // ── ADD NOTE TO MONTHLY HISTORY (Append-only — never overwrites!) ────
  router.post('/notes', auth, async (req, res) => {
    const client = await db.getClient();
    try {
      const flags = await getRatingRoleFlags(req.user);
      if (!flags.isAdmin && !flags.canManageRatings) {
        return res.status(403).json({ error: 'Access denied: Only Admin or authorized raters can add rating notes.' });
      }

      const { user_id, rating_month, note, notify = false } = req.body;
      const targetUserId = Number(user_id);
      const noteText = String(note || '').trim();
      if (!targetUserId || !MONTH_RE.test(rating_month || '') || !noteText) {
        return res.status(400).json({ error: 'user_id, rating_month (YYYY-MM), and non-empty note are required.' });
      }
      if (!flags.isAdmin && targetUserId === Number(req.user.id)) {
        return res.status(403).json({ error: 'You cannot add review notes to yourself.' });
      }

      const { rows: targetRows } = await client.query('SELECT id, name, role FROM users WHERE id = $1', [targetUserId]);
      if (targetRows.length === 0) return res.status(404).json({ error: 'Employee not found.' });
      if (targetRows[0].role === 'admin') {
        return res.status(400).json({ error: 'Admin accounts are not part of employee ratings.' });
      }

      const isOfficial = flags.isAdmin;
      await client.query('BEGIN');

      // Append to permanent monthly history
      const { rows: inserted } = await client.query(
        `INSERT INTO rating_notes (user_id, rating_month, note, author_id, is_official)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, user_id, rating_month, note, author_id, is_official, created_at`,
        [targetUserId, rating_month, noteText, req.user.id, isOfficial]
      );

      // Keep latest note synced on employee_monthly_ratings for backwards compatibility
      if (isOfficial) {
        const { rows: existingOff } = await client.query(
          'SELECT id FROM employee_monthly_ratings WHERE user_id = $1 AND rating_month = $2 AND is_official = TRUE',
          [targetUserId, rating_month]
        );
        if (existingOff.length > 0) {
          await client.query(
            'UPDATE employee_monthly_ratings SET improvement_note = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
            [noteText, existingOff[0].id]
          );
        } else {
          await client.query(
            `INSERT INTO employee_monthly_ratings (user_id, rating_month, improvement_note, rated_by, is_official, updated_at)
             VALUES ($1, $2, $3, $4, TRUE, CURRENT_TIMESTAMP)`,
            [targetUserId, rating_month, noteText, req.user.id]
          );
        }
      } else {
        const { rows: existingRev } = await client.query(
          'SELECT id FROM employee_monthly_ratings WHERE user_id = $1 AND rating_month = $2 AND is_official = FALSE AND rated_by = $3',
          [targetUserId, rating_month, req.user.id]
        );
        if (existingRev.length > 0) {
          await client.query(
            'UPDATE employee_monthly_ratings SET improvement_note = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
            [noteText, existingRev[0].id]
          );
        } else {
          await client.query(
            `INSERT INTO employee_monthly_ratings (user_id, rating_month, improvement_note, rated_by, is_official, updated_at)
             VALUES ($1, $2, $3, $4, FALSE, CURRENT_TIMESTAMP)`,
            [targetUserId, rating_month, noteText, req.user.id]
          );
        }
      }

      await client.query('COMMIT');

      const { rows: authorRows } = await db.query('SELECT name, role FROM users WHERE id = $1', [req.user.id]);
      const createdNote = {
        ...inserted[0],
        author_name: authorRows[0]?.name || req.user.name || 'User',
        author_role: authorRows[0]?.role || req.user.role || ''
      };

      if (isOfficial && notify) {
        const preview = noteText.length > 120 ? `${noteText.slice(0, 117)}…` : noteText;
        await createNotification(
          targetUserId,
          req.user.id,
          `New rating note for ${formatRatingMonthLabel(rating_month)}: "${preview}"`
        );
      }

      res.status(201).json({ success: true, note: createdNote });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      res.status(500).json({ error: err.message });
    } finally {
      client.release();
    }
  });

  // ── EMPLOYEE OF THE MONTH TOGGLE (Admin only, multiple allowed!) ─────
  router.put('/eotm', auth, adminOnly, async (req, res) => {
    try {
      const { user_id, rating_month, is_employee_of_month, eotm_note = '' } = req.body;
      const targetUserId = Number(user_id);
      if (!targetUserId || !MONTH_RE.test(rating_month || '')) {
        return res.status(400).json({ error: 'Valid user_id and rating_month (YYYY-MM) are required.' });
      }

      const { rows: existing } = await db.query(
        'SELECT id FROM employee_monthly_ratings WHERE user_id = $1 AND rating_month = $2 AND is_official = TRUE',
        [targetUserId, rating_month]
      );

      let row;
      if (existing.length > 0) {
        const { rows } = await db.query(
          `UPDATE employee_monthly_ratings
           SET is_employee_of_month = $1, eotm_note = $2, updated_at = CURRENT_TIMESTAMP
           WHERE id = $3 RETURNING *`,
          [Boolean(is_employee_of_month), String(eotm_note || '').trim(), existing[0].id]
        );
        row = rows[0];
      } else {
        const { rows } = await db.query(
          `INSERT INTO employee_monthly_ratings (user_id, rating_month, is_official, is_employee_of_month, eotm_note, rated_by, updated_at)
           VALUES ($1, $2, TRUE, $3, $4, $5, CURRENT_TIMESTAMP) RETURNING *`,
          [targetUserId, rating_month, Boolean(is_employee_of_month), String(eotm_note || '').trim(), req.user.id]
        );
        row = rows[0];
      }

      if (Boolean(is_employee_of_month)) {
        await createNotification(
          targetUserId,
          req.user.id,
          `🏆 Congratulations! You have been recognized as Employee of the Month for ${formatRatingMonthLabel(rating_month)}!`
        );
      }

      res.json({ success: true, row });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── CONCERNS / DISAGREEMENTS AGAINST ADMIN RATING ────────────────────
  router.post('/concerns', auth, async (req, res) => {
    try {
      const flags = await getRatingRoleFlags(req.user);
      if (!flags.canViewAll) {
        return res.status(403).json({ error: 'Only HR, Admin, or authorized raters can raise rating concerns.' });
      }
      const { user_id, rating_month, criterion_id, suggested_score, reason } = req.body;
      const targetUserId = Number(user_id);
      if (!targetUserId || !MONTH_RE.test(rating_month || '') || !reason || !reason.trim()) {
        return res.status(400).json({ error: 'user_id, rating_month, and reason are required.' });
      }

      const sugScore = suggested_score !== undefined && suggested_score !== null && suggested_score !== ''
        ? Number(suggested_score)
        : null;
      if (sugScore !== null && (!Number.isInteger(sugScore) || sugScore < 1 || sugScore > 5)) {
        return res.status(400).json({ error: 'Suggested score must be between 1 and 5.' });
      }

      // Snapshot current Admin official score
      let adminScore = null;
      const critId = criterion_id ? Number(criterion_id) : null;
      if (critId) {
        const { rows: offRows } = await db.query(
          `SELECT s.score
           FROM employee_monthly_ratings r
           JOIN employee_monthly_rating_scores s ON s.rating_id = r.id
           WHERE r.user_id = $1 AND r.rating_month = $2 AND r.is_official = TRUE AND s.criterion_id = $3`,
          [targetUserId, rating_month, critId]
        );
        if (offRows.length > 0) adminScore = Number(offRows[0].score);
      }

      const { rows } = await db.query(
        `INSERT INTO rating_concerns (user_id, rating_month, criterion_id, raised_by, admin_score, suggested_score, reason, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
         RETURNING *`,
        [targetUserId, rating_month, critId, req.user.id, adminScore, sugScore, reason.trim()]
      );

      // Notify all Admins
      const { rows: admins } = await db.query("SELECT id FROM users WHERE role = 'admin'");
      const { rows: empRows } = await db.query('SELECT name FROM users WHERE id = $1', [targetUserId]);
      const empName = empRows[0]?.name || 'Employee';
      for (const a of admins) {
        await createNotification(
          a.id,
          req.user.id,
          `${req.user.name} raised a rating concern for ${empName} (${formatRatingMonthLabel(rating_month)}).`
        );
      }

      res.status(201).json(rows[0]);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Admin accepts or dismisses a concern (ONLY Admin can change the official rating!)
  router.put('/concerns/:concernId', auth, adminOnly, async (req, res) => {
    const client = await db.getClient();
    try {
      const { concernId } = req.params;
      const { action, admin_reply = '' } = req.body; // 'accept' | 'dismiss'
      if (!['accept', 'dismiss'].includes(action)) {
        return res.status(400).json({ error: 'Action must be "accept" or "dismiss".' });
      }

      const { rows: cRows } = await client.query('SELECT * FROM rating_concerns WHERE id = $1', [concernId]);
      if (cRows.length === 0) return res.status(404).json({ error: 'Concern not found' });
      const concern = cRows[0];

      await client.query('BEGIN');

      if (action === 'accept' && concern.criterion_id && concern.suggested_score) {
        const { rows: offRows } = await client.query(
          'SELECT id FROM employee_monthly_ratings WHERE user_id = $1 AND rating_month = $2 AND is_official = TRUE',
          [concern.user_id, concern.rating_month]
        );
        let ratingId;
        if (offRows.length > 0) {
          ratingId = offRows[0].id;
          await client.query('UPDATE employee_monthly_ratings SET rated_by = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [req.user.id, ratingId]);
        } else {
          const { rows: ins } = await client.query(
            'INSERT INTO employee_monthly_ratings (user_id, rating_month, is_official, rated_by) VALUES ($1, $2, TRUE, $3) RETURNING id',
            [concern.user_id, concern.rating_month, req.user.id]
          );
          ratingId = ins[0].id;
        }
        await client.query(
          `INSERT INTO employee_monthly_rating_scores (rating_id, criterion_id, score)
           VALUES ($1, $2, $3)
           ON CONFLICT (rating_id, criterion_id)
           DO UPDATE SET score = EXCLUDED.score`,
          [ratingId, concern.criterion_id, concern.suggested_score]
        );
        await syncRatingTotalAndTopPerformer(ratingId, client);
      }

      const newStatus = action === 'accept' ? 'accepted' : 'dismissed';
      const { rows: updated } = await client.query(
        `UPDATE rating_concerns
         SET status = $1, admin_reply = $2, resolved_by = $3, resolved_at = CURRENT_TIMESTAMP
         WHERE id = $4 RETURNING *`,
        [newStatus, String(admin_reply || '').trim(), req.user.id, concernId]
      );

      await client.query('COMMIT');

      await createNotification(
        concern.raised_by,
        req.user.id,
        `Admin ${newStatus} your rating concern for ${formatRatingMonthLabel(concern.rating_month)}${admin_reply ? `: "${admin_reply}"` : '.'}`
      );

      res.json({ success: true, concern: updated[0] });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      res.status(500).json({ error: err.message });
    } finally {
      client.release();
    }
  });

  // ── 3-SHEET FORMATTED EXCELJS EXPORT (.xlsx) ─────────────────────────
  router.get('/export', auth, async (req, res) => {
    try {
      const flags = await getRatingRoleFlags(req.user);
      if (!flags.canViewAll) {
        return res.status(403).json({ error: 'Access denied: Only Admin, HR, or authorized raters can export ratings.' });
      }
      const month = MONTH_RE.test(req.query.month || '') ? req.query.month : getCurrentRatingMonth();
      const data = await buildRatingsOverviewData(month, req.user, flags);

      // Local helpers for clean, consistent labels & sizing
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

      const ROLE_UPPER = new Set(['hr', 'qs', 'mcp', 'it', 'qa', 'ui', 'ux', 'ceo', 'cto', 'cfo']);
      const formatRoleLabel = (role) => {
        if (!role) return '';
        return role
          .replace(/_/g, ' ')
          .split(/\s+/)
          .filter(Boolean)
          .map(w => (ROLE_UPPER.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
          .join(' ');
      };

      const calcRowHeight = (entries, minHeight = 24, lineHeight = 14, pad = 10) => {
        let maxLines = 1;
        for (const [text, colWidth] of entries) {
          if (!text) continue;
          const str = String(text);
          const charsPerLine = Math.max(10, Math.floor(colWidth * 1.05));
          const lines = str
            .split(/\r?\n/)
            .reduce((sum, part) => sum + Math.max(1, Math.ceil(part.length / charsPerLine)), 0);
          if (lines > maxLines) maxLines = lines;
        }
        return Math.max(minHeight, maxLines * lineHeight + pad);
      };

      // DoneIt native light palette (white / slate-gray / soft amber)
      const PALETTE = {
        titleBg: 'FFFEF3C7',      // amber-100
        titleFg: 'FF1F2937',      // gray-800
        subBg: 'FFFFFBEB',        // amber-50
        subFg: 'FF4B5563',        // gray-600
        headerBg: 'FFF3F4F6',     // gray-100
        subHeaderBg: 'FFF9FAFB',  // gray-50
        headerFg: 'FF1F2937',     // gray-800
        amberAccent: 'FFD97706',  // amber-600
        amberSoft: 'FFF59E0B',    // amber-500
        border: 'FFE5E7EB',       // gray-200
        borderMed: 'FFD1D5DB',    // gray-300
        footerBg: 'FFF3F4F6',     // gray-100
        zebra: 'FFF9FAFB',        // gray-50
        white: 'FFFFFFFF',
        text: 'FF111827',         // gray-900
        muted: 'FF6B7280'         // gray-500
      };

      const SCORE_COLORS = {
        1: { bg: 'FFD1FAE5', fg: 'FF065F46' }, // emerald
        2: { bg: 'FFDBEAFE', fg: 'FF1E40AF' }, // blue
        3: { bg: 'FFFEF3C7', fg: 'FF92400E' }, // amber
        4: { bg: 'FFFFEDD5', fg: 'FF9A3412' }, // orange
        5: { bg: 'FFFFE4E6', fg: 'FF9F1239' }  // rose
      };

      const thinBorder = {
        top: { style: 'thin', color: { argb: PALETTE.border } },
        bottom: { style: 'thin', color: { argb: PALETTE.border } },
        left: { style: 'thin', color: { argb: PALETTE.border } },
        right: { style: 'thin', color: { argb: PALETTE.border } }
      };

      const headerBorder = {
        top: { style: 'thin', color: { argb: PALETTE.borderMed } },
        bottom: { style: 'thin', color: { argb: PALETTE.borderMed } },
        left: { style: 'thin', color: { argb: PALETTE.borderMed } },
        right: { style: 'thin', color: { argb: PALETTE.borderMed } }
      };

      const headerBottomBorder = {
        top: { style: 'thin', color: { argb: PALETTE.borderMed } },
        bottom: { style: 'medium', color: { argb: PALETTE.amberAccent } },
        left: { style: 'thin', color: { argb: PALETTE.borderMed } },
        right: { style: 'thin', color: { argb: PALETTE.borderMed } }
      };

      const wb = new ExcelJS.Workbook();
      wb.creator = 'DoneIt Task Portal';
      wb.created = new Date();

      const applyLandscapePrint = (ws, printTitlesRow = null) => {
        ws.pageSetup = {
          paperSize: 9, // A4
          orientation: 'landscape',
          fitToPage: true,
          fitToWidth: 1,
          fitToHeight: 0,
          horizontalCentered: true,
          margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }
        };
        if (printTitlesRow) {
          ws.pageSetup.printTitlesRow = printTitlesRow;
        }
        ws.properties.defaultRowHeight = 20;
      };

      const addBanner = (ws, lastColL, title, subtitle) => {
        ws.mergeCells(`A1:${lastColL}1`);
        const t = ws.getCell('A1');
        t.value = title;
        t.font = { name: 'Arial', size: 14, bold: true, color: { argb: PALETTE.titleFg } };
        t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.titleBg } };
        t.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        t.border = { bottom: { style: 'thin', color: { argb: PALETTE.amberSoft } } };
        ws.getRow(1).height = 30;

        ws.mergeCells(`A2:${lastColL}2`);
        const s = ws.getCell('A2');
        s.value = subtitle;
        s.font = { name: 'Arial', size: 9.5, italic: true, color: { argb: PALETTE.subFg } };
        s.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.subBg } };
        s.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };
        s.border = { bottom: { style: 'thin', color: { argb: PALETTE.borderMed } } };
        ws.getRow(2).height = 20;

        ws.getRow(3).height = 8;
      };

      // ════════════════════════════════════════════════════════════════
      // SHEET 1: MONTHLY VARIABLE PAY RATINGS (2-row grouped headers)
      // ════════════════════════════════════════════════════════════════
      const criteriaCount = data.criteria.length;
      const totalCols = 3 + criteriaCount * 2 + 5; // #, Employee, Role, (Score, Pts)*N, Total Pts, Total %, Status, Concerns, Improvement Note
      const lastColL = getExcelColLetter(totalCols);

      const ws = wb.addWorksheet(`${month} Variable Pay`, {
        views: [{ state: 'frozen', ySplit: 5, xSplit: 2, showGridLines: true }]
      });
      applyLandscapePrint(ws, '1:5');

      addBanner(
        ws,
        lastColL,
        `DoneIt — Variable Pay & Monthly Ratings (${data.monthLabel})`,
        `Scale: 1 = Highest (Full Weightage)  |  2 = Good  |  3 = Average  |  4 = Below Avg  |  5 = Lowest   •   Total Weightage: ${data.totalWeightage}%   •   <50% for 3+ consecutive months triggers policy warning`
      );

      const totalPtsCol = 4 + criteriaCount * 2;
      const totalPctCol = totalPtsCol + 1;
      const statusCol = totalPctCol + 1;
      const concernsCol = statusCol + 1;
      const noteCol = concernsCol + 1;

      ws.getRow(4).height = 26;
      ws.getRow(5).height = 20;

      // Vertical-merged fixed header columns
      const fixedHeaders = [
        [1, '#'],
        [2, 'Employee Name'],
        [3, 'Role'],
        [totalPtsCol, `Total Pts\n(/${data.totalWeightage})`],
        [totalPctCol, 'Total %'],
        [statusCol, 'Status'],
        [concernsCol, 'Concerns'],
        [noteCol, 'Improvement Note']
      ];
      for (const [colIdx, label] of fixedHeaders) {
        const colL = getExcelColLetter(colIdx);
        ws.mergeCells(`${colL}4:${colL}5`);
        const topCell = ws.getCell(4, colIdx);
        topCell.value = label;
        topCell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.headerFg } };
        topCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.headerBg } };
        topCell.alignment = { vertical: 'middle', horizontal: colIdx === 2 || colIdx === noteCol ? 'left' : 'center', wrapText: true, indent: colIdx === 2 || colIdx === noteCol ? 1 : 0 };
        topCell.border = headerBorder;
        ws.getCell(5, colIdx).border = headerBottomBorder;
      }

      // Grouped 2-row parameter headers (Score | Pts)
      data.criteria.forEach((c, cIdx) => {
        const scoreColIdx = 4 + cIdx * 2;
        const ptsColIdx = scoreColIdx + 1;
        const sL = getExcelColLetter(scoreColIdx);
        const pL = getExcelColLetter(ptsColIdx);

        ws.mergeCells(`${sL}4:${pL}4`);
        const groupCell = ws.getCell(4, scoreColIdx);
        groupCell.value = `${getShortParamName(c.name)} (${c.weightage}%)`;
        groupCell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.headerFg } };
        groupCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.headerBg } };
        groupCell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        groupCell.border = headerBorder;
        ws.getCell(4, ptsColIdx).border = headerBorder;

        const scoreHdr = ws.getCell(5, scoreColIdx);
        scoreHdr.value = 'Score';
        scoreHdr.font = { name: 'Arial', size: 8.5, bold: true, color: { argb: PALETTE.subFg } };
        scoreHdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.subHeaderBg } };
        scoreHdr.alignment = { vertical: 'middle', horizontal: 'center' };
        scoreHdr.border = headerBottomBorder;

        const ptsHdr = ws.getCell(5, ptsColIdx);
        ptsHdr.value = 'Pts';
        ptsHdr.font = { name: 'Arial', size: 8.5, bold: true, color: { argb: PALETTE.subFg } };
        ptsHdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.subHeaderBg } };
        ptsHdr.alignment = { vertical: 'middle', horizontal: 'center' };
        ptsHdr.border = headerBottomBorder;
      });

      const dataStartRow = 6;
      const noteColWidth = 42;
      const roleColWidth = 21;
      const nameColWidth = 20;

      data.rows.forEach((r, idx) => {
        const rowNum = dataStartRow + idx;
        const roleLabel = formatRoleLabel(r.role);
        const statusText = r.is_employee_of_month && r.is_top_performer
          ? 'EOTM • Top Performer'
          : r.is_employee_of_month
          ? 'Employee of the Month'
          : r.is_top_performer
          ? 'Top Performer'
          : r.lowStreak >= 3
          ? `Warning (${r.lowStreak}m <50%)`
          : r.totalPct === null
          ? 'Pending'
          : r.totalPct < 50
          ? 'Below 50%'
          : r.band;

        const concernsLabel = r.openConcernsCount > 0
          ? `${r.openConcernsCount} Open`
          : r.concerns.length > 0
          ? `${r.concerns.length} Resolved`
          : '—';

        const row = ws.getRow(rowNum);
        const zebra = idx % 2 === 1 ? PALETTE.zebra : PALETTE.white;

        row.getCell(1).value = idx + 1;
        row.getCell(2).value = r.name;
        row.getCell(3).value = roleLabel;

        const ptsCellRefs = [];
        data.criteria.forEach((c, cIdx) => {
          const s = r.scores[c.id];
          const p = r.pointsMap[c.id];
          const sCol = 4 + cIdx * 2;
          const pCol = sCol + 1;
          row.getCell(sCol).value = s >= 1 && s <= 5 ? s : null;
          row.getCell(pCol).value = p !== null && p !== undefined ? p : null;
          ptsCellRefs.push(`${getExcelColLetter(pCol)}${rowNum}`);
        });

        const noteHistoryText = (r.notes && r.notes.length > 0)
          ? r.notes.map(n => {
              const d = n.created_at ? new Date(n.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '';
              return d ? `[${d}] ${n.note}` : n.note;
            }).join('\n')
          : (r.improvement_note || '');

        row.getCell(statusCol).value = statusText;
        row.getCell(concernsCol).value = concernsLabel;
        row.getCell(noteCol).value = noteHistoryText;

        for (let col = 1; col <= totalCols; col++) {
          const cell = row.getCell(col);
          cell.border = thinBorder;
          cell.font = { name: 'Arial', size: 9.5, color: { argb: PALETTE.text } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
          const isLeft = col === 2 || col === noteCol;
          cell.alignment = {
            vertical: 'middle',
            horizontal: isLeft ? 'left' : 'center',
            wrapText: col === noteCol || col === 2 || col === 3,
            indent: isLeft ? 1 : 0
          };
        }
        row.getCell(1).font = { name: 'Arial', size: 9, color: { argb: PALETTE.muted } };
        row.getCell(2).font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.text } };
        row.getCell(3).font = { name: 'Arial', size: 9, color: { argb: PALETTE.subFg } };

        // Color-coded 1-5 scores
        data.criteria.forEach((c, cIdx) => {
          const s = r.scores[c.id];
          if (SCORE_COLORS[s]) {
            const sCell = row.getCell(4 + cIdx * 2);
            sCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[s].bg } };
            sCell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: SCORE_COLORS[s].fg } };
          }
          const pCell = row.getCell(4 + cIdx * 2 + 1);
          pCell.numFmt = '0.##';
        });

        // Total Pts formula
        const tpCell = row.getCell(totalPtsCol);
        if (ptsCellRefs.length > 0 && r.earnedPoints !== null) {
          tpCell.value = { formula: `SUM(${ptsCellRefs.join(',')})`, result: r.earnedPoints };
          tpCell.numFmt = Number.isInteger(r.earnedPoints) ? '0' : '0.0';
          tpCell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.text } };
        } else {
          tpCell.value = null;
        }

        // Total % formula (true Excel percentage 0.0%)
        const pctCell = row.getCell(totalPctCol);
        if (data.totalWeightage > 0 && r.totalPct !== null) {
          pctCell.value = {
            formula: `IFERROR(${getExcelColLetter(totalPtsCol)}${rowNum}/${data.totalWeightage},"")`,
            result: r.totalPct / 100
          };
          pctCell.numFmt = '0.0%';
          const bandColor = r.totalPct >= 85 ? 1 : r.totalPct >= 70 ? 2 : r.totalPct >= 50 ? 3 : 5;
          pctCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[bandColor].bg } };
          pctCell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: SCORE_COLORS[bandColor].fg } };
        } else {
          pctCell.value = null;
        }

        // Status badge styling
        const stCell = row.getCell(statusCol);
        if (r.is_employee_of_month) {
          stCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[3].bg } };
          stCell.font = { name: 'Arial', size: 9, bold: true, color: { argb: SCORE_COLORS[3].fg } };
        } else if (r.lowStreak >= 3 || (r.totalPct !== null && r.totalPct < 50)) {
          stCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[5].bg } };
          stCell.font = { name: 'Arial', size: 9, bold: true, color: { argb: SCORE_COLORS[5].fg } };
        } else if (r.totalPct === null) {
          stCell.font = { name: 'Arial', size: 9, italic: true, color: { argb: PALETTE.muted } };
        }

        // Concerns styling
        const conCell = row.getCell(concernsCol);
        if (r.openConcernsCount > 0) {
          conCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[3].bg } };
          conCell.font = { name: 'Arial', size: 9, bold: true, color: { argb: SCORE_COLORS[3].fg } };
        } else if (r.concerns.length > 0) {
          conCell.font = { name: 'Arial', size: 9, color: { argb: 'FF065F46' } };
        } else {
          conCell.font = { name: 'Arial', size: 9, color: { argb: PALETTE.muted } };
        }

        row.height = calcRowHeight([
          [noteHistoryText, noteColWidth],
          [roleLabel, roleColWidth],
          [r.name, nameColWidth]
        ], 24, 14, 10);
      });

      // TEAM AVERAGE summary row
      const dataEndRow = dataStartRow + data.rows.length - 1;
      if (data.rows.length > 0) {
        const avgRowNum = dataEndRow + 1;
        const avgRow = ws.getRow(avgRowNum);
        avgRow.height = 24;

        for (let col = 1; col <= totalCols; col++) {
          const cell = avgRow.getCell(col);
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.footerBg } };
          cell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.headerFg } };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FF9CA3AF' } },
            bottom: { style: 'medium', color: { argb: PALETTE.amberAccent } },
            left: { style: 'thin', color: { argb: PALETTE.borderMed } },
            right: { style: 'thin', color: { argb: PALETTE.borderMed } }
          };
          cell.alignment = { vertical: 'middle', horizontal: col === 2 || col === noteCol ? 'left' : 'center', indent: col === 2 || col === noteCol ? 1 : 0 };
        }
        ws.mergeCells(`A${avgRowNum}:C${avgRowNum}`);
        avgRow.getCell(1).value = 'TEAM AVERAGE';
        avgRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };

        data.criteria.forEach((c, cIdx) => {
          const pCol = 4 + cIdx * 2 + 1;
          const pL = getExcelColLetter(pCol);
          const avgObj = data.summary.criteriaAverages?.find(ca => Number(ca.id) === Number(c.id));
          const cAvg = avgObj?.avgPts ?? null;
          if (cAvg !== null) {
            const cell = avgRow.getCell(pCol);
            cell.value = {
              formula: `IFERROR(ROUND(AVERAGE(${pL}${dataStartRow}:${pL}${dataEndRow}),1),"")`,
              result: cAvg
            };
            cell.numFmt = '0.0';
          }
        });

        const tpL = getExcelColLetter(totalPtsCol);
        const ratedPtsVals = data.rows.map(r => r.earnedPoints).filter(v => v !== null && v !== undefined);
        const avgEarnedPts = ratedPtsVals.length > 0
          ? Math.round((ratedPtsVals.reduce((a, b) => a + b, 0) / ratedPtsVals.length) * 10) / 10
          : null;
        if (avgEarnedPts !== null) {
          const tpAvgCell = avgRow.getCell(totalPtsCol);
          tpAvgCell.value = {
            formula: `IFERROR(ROUND(AVERAGE(${tpL}${dataStartRow}:${tpL}${dataEndRow}),1),"")`,
            result: avgEarnedPts
          };
          tpAvgCell.numFmt = '0.0';
        }

        const pctL = getExcelColLetter(totalPctCol);
        if (data.summary.teamAvgPct !== null) {
          const pctAvgCell = avgRow.getCell(totalPctCol);
          pctAvgCell.value = {
            formula: `IFERROR(AVERAGE(${pctL}${dataStartRow}:${pctL}${dataEndRow}),"")`,
            result: data.summary.teamAvgPct / 100
          };
          pctAvgCell.numFmt = '0.0%';
        }

        const ratedCount = data.summary.ratedCount ?? 0;
        const totalEmp = data.summary.totalEmployees ?? data.rows.length;
        avgRow.getCell(statusCol).value = `${ratedCount} of ${totalEmp} rated`;
        avgRow.getCell(statusCol).font = { name: 'Arial', size: 9, italic: true, color: { argb: PALETTE.subFg } };

        const openTotal = data.summary.totalOpenConcerns ?? 0;
        avgRow.getCell(concernsCol).value = openTotal > 0 ? `${openTotal} Open` : '0 Open';
        avgRow.getCell(concernsCol).font = { name: 'Arial', size: 9, color: { argb: openTotal > 0 ? SCORE_COLORS[3].fg : PALETTE.subFg } };

        const eotmNames = (data.summary.eotmWinners || []).map(w => w.name).join(', ');
        avgRow.getCell(noteCol).value = eotmNames ? `Employee(s) of the Month: ${eotmNames}` : '';
        avgRow.getCell(noteCol).font = { name: 'Arial', size: 9, bold: true, color: { argb: SCORE_COLORS[3].fg } };
      }

      // Column widths — tuned so grouped headers never clip
      ws.getColumn(1).width = 5;
      ws.getColumn(2).width = nameColWidth;
      ws.getColumn(3).width = roleColWidth;
      for (let cIdx = 0; cIdx < criteriaCount; cIdx++) {
        ws.getColumn(4 + cIdx * 2).width = 10;
        ws.getColumn(4 + cIdx * 2 + 1).width = 9;
      }
      ws.getColumn(totalPtsCol).width = 12;
      ws.getColumn(totalPctCol).width = 11;
      ws.getColumn(statusCol).width = 23;
      ws.getColumn(concernsCol).width = 13;
      ws.getColumn(noteCol).width = noteColWidth;

      // ════════════════════════════════════════════════════════════════
      // SHEET 2: CONCERNS & SEPARATE REVIEWER RATINGS
      // ════════════════════════════════════════════════════════════════
      const ws2 = wb.addWorksheet('Concerns & Reviews', {
        views: [{ state: 'frozen', ySplit: 4, showGridLines: true }]
      });
      applyLandscapePrint(ws2);

      const ws2ColCount = Math.max(8, 3 + criteriaCount + 3);
      const ws2LastColL = getExcelColLetter(ws2ColCount);
      addBanner(
        ws2,
        ws2LastColL,
        `DoneIt — Concerns & Reviewer Ratings (${data.monthLabel})`,
        'Section A lists all concerns / disagreements raised on monthly scores. Section B lists separate ratings submitted by authorized reviewers.'
      );

      // Section A Header
      const conHeaders = ['Employee', 'Parameter', 'Current Score', 'Suggested Score', 'Raised By', 'Reason', 'Status', 'Reply'];
      const ws2HdrRow = ws2.getRow(4);
      ws2HdrRow.values = conHeaders;
      ws2HdrRow.height = 24;
      for (let col = 1; col <= 8; col++) {
        const c = ws2HdrRow.getCell(col);
        c.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.headerFg } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.headerBg } };
        c.alignment = { vertical: 'middle', horizontal: col === 1 || col === 2 || col === 6 || col === 8 ? 'left' : 'center', indent: col === 1 || col === 6 || col === 8 ? 1 : 0 };
        c.border = headerBottomBorder;
      }

      const allConcerns = [];
      for (const r of data.rows) {
        for (const con of (r.concerns || [])) {
          allConcerns.push({ empName: r.name, ...con });
        }
      }

      let curRow = 5;
      if (allConcerns.length === 0) {
        ws2.mergeCells(`A${curRow}:H${curRow}`);
        const emptyCell = ws2.getCell(`A${curRow}`);
        emptyCell.value = 'No concerns raised for this month.';
        emptyCell.font = { name: 'Arial', size: 9.5, italic: true, color: { argb: PALETTE.muted } };
        emptyCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        emptyCell.border = thinBorder;
        ws2.getRow(curRow).height = 24;
        curRow++;
      } else {
        allConcerns.forEach((con, idx) => {
          const row = ws2.getRow(curRow);
          const statusUpper = String(con.status || 'open').toUpperCase();
          row.values = [
            con.empName,
            con.criterion_name || 'Overall',
            con.admin_score ?? '—',
            con.suggested_score ?? '—',
            con.raised_by_name || 'Reviewer',
            con.reason || '',
            statusUpper,
            con.admin_reply || ''
          ];
          const zebra = idx % 2 === 1 ? PALETTE.zebra : PALETTE.white;
          for (let col = 1; col <= 8; col++) {
            const cell = row.getCell(col);
            cell.border = thinBorder;
            cell.font = { name: 'Arial', size: 9.5, color: { argb: PALETTE.text } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
            const isLeft = col === 1 || col === 2 || col === 6 || col === 8;
            cell.alignment = {
              vertical: 'middle',
              horizontal: isLeft ? 'left' : 'center',
              wrapText: col === 2 || col === 6 || col === 8,
              indent: isLeft ? 1 : 0
            };
          }
          row.getCell(1).font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.text } };
          const stCell = row.getCell(7);
          if (statusUpper === 'ACCEPTED') {
            stCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[1].bg } };
            stCell.font = { name: 'Arial', size: 9, bold: true, color: { argb: SCORE_COLORS[1].fg } };
          } else if (statusUpper === 'OPEN') {
            stCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[3].bg } };
            stCell.font = { name: 'Arial', size: 9, bold: true, color: { argb: SCORE_COLORS[3].fg } };
          } else {
            stCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.headerBg } };
            stCell.font = { name: 'Arial', size: 9, bold: true, color: { argb: PALETTE.subFg } };
          }
          row.height = calcRowHeight([
            [con.reason, 36],
            [con.admin_reply, 34],
            [con.criterion_name, 26]
          ], 24, 14, 10);
          curRow++;
        });
      }

      // Section B: Separate Reviewer Ratings
      curRow += 2;
      const revTotalCols = 3 + criteriaCount + 3; // Employee, Reviewer, Role, params..., Total Pts, Total %, Note
      const revLastColL = getExcelColLetter(revTotalCols);
      ws2.mergeCells(`A${curRow}:${revLastColL}${curRow}`);
      const secTitle = ws2.getCell(`A${curRow}`);
      secTitle.value = `Separate Reviewer Ratings (${data.monthLabel})`;
      secTitle.font = { name: 'Arial', size: 11, bold: true, color: { argb: PALETTE.titleFg } };
      secTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.titleBg } };
      secTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      secTitle.border = { bottom: { style: 'thin', color: { argb: PALETTE.amberSoft } } };
      ws2.getRow(curRow).height = 24;
      curRow++;

      const revHeaders = [
        'Employee',
        'Reviewer',
        'Reviewer Role',
        ...data.criteria.map(c => `${getShortParamName(c.name)}\n(${c.weightage}%)`),
        `Total Pts\n(/${data.totalWeightage})`,
        'Total %',
        'Reviewer Note'
      ];
      const revHdrRow = ws2.getRow(curRow);
      revHdrRow.values = revHeaders;
      revHdrRow.height = 28;
      for (let col = 1; col <= revTotalCols; col++) {
        const c = revHdrRow.getCell(col);
        c.font = { name: 'Arial', size: 9, bold: true, color: { argb: PALETTE.headerFg } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.headerBg } };
        c.alignment = { vertical: 'middle', horizontal: col <= 2 || col === revTotalCols ? 'left' : 'center', wrapText: true, indent: col <= 2 || col === revTotalCols ? 1 : 0 };
        c.border = headerBottomBorder;
      }
      curRow++;

      const allReviews = [];
      for (const r of data.rows) {
        for (const rv of (r.reviewerRatings || [])) {
          allReviews.push({ empName: r.name, ...rv });
        }
      }

      if (allReviews.length === 0) {
        ws2.mergeCells(`A${curRow}:${revLastColL}${curRow}`);
        const emptyRev = ws2.getCell(`A${curRow}`);
        emptyRev.value = 'No separate reviewer ratings submitted for this month.';
        emptyRev.font = { name: 'Arial', size: 9.5, italic: true, color: { argb: PALETTE.muted } };
        emptyRev.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        emptyRev.border = thinBorder;
        ws2.getRow(curRow).height = 24;
      } else {
        allReviews.forEach((rv, idx) => {
          const row = ws2.getRow(curRow);
          const zebra = idx % 2 === 1 ? PALETTE.zebra : PALETTE.white;
          const vals = [
            rv.empName,
            rv.rated_by_name || 'Reviewer',
            formatRoleLabel(rv.rated_by_role),
            ...data.criteria.map(c => {
              const s = rv.scores?.[c.id];
              const p = rv.pointsMap?.[c.id];
              return s >= 1 && s <= 5 ? `${s} (${p ?? 0} pts)` : '—';
            }),
            rv.earnedPoints !== null && rv.earnedPoints !== undefined ? rv.earnedPoints : null,
            rv.totalPct !== null && rv.totalPct !== undefined ? rv.totalPct / 100 : null,
            rv.improvement_note || ''
          ];
          row.values = vals;
          for (let col = 1; col <= revTotalCols; col++) {
            const cell = row.getCell(col);
            cell.border = thinBorder;
            cell.font = { name: 'Arial', size: 9.5, color: { argb: PALETTE.text } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
            const isLeft = col <= 2 || col === revTotalCols;
            cell.alignment = {
              vertical: 'middle',
              horizontal: isLeft ? 'left' : 'center',
              wrapText: col === revTotalCols,
              indent: isLeft ? 1 : 0
            };
          }
          row.getCell(1).font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.text } };
          row.getCell(revTotalCols - 2).font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.text } };
          const rPctCell = row.getCell(revTotalCols - 1);
          if (rv.totalPct !== null && rv.totalPct !== undefined) {
            rPctCell.numFmt = '0.0%';
            const bColor = rv.totalPct >= 85 ? 1 : rv.totalPct >= 70 ? 2 : rv.totalPct >= 50 ? 3 : 5;
            rPctCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[bColor].bg } };
            rPctCell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: SCORE_COLORS[bColor].fg } };
          }
          row.height = calcRowHeight([[rv.improvement_note, 34]], 24, 14, 10);
          curRow++;
        });
      }

      ws2.getColumn(1).width = 18;
      ws2.getColumn(2).width = 26;
      ws2.getColumn(3).width = 16;
      for (let i = 4; i <= ws2ColCount; i++) {
        if (i === 6) {
          ws2.getColumn(i).width = 34;
        } else if (i === 8) {
          ws2.getColumn(i).width = 28;
        } else if (i === revTotalCols) {
          ws2.getColumn(i).width = 36;
        } else {
          ws2.getColumn(i).width = 14;
        }
      }

      // ════════════════════════════════════════════════════════════════
      // SHEET 3: SCALE & WEIGHTAGE REFERENCE
      // ════════════════════════════════════════════════════════════════
      const ws3 = wb.addWorksheet('Scale & Weightage', {
        views: [{ state: 'frozen', ySplit: 4, showGridLines: true }]
      });
      applyLandscapePrint(ws3);

      addBanner(
        ws3,
        'H',
        'DoneIt — Rating Parameters, Weightage & Score Scale',
        `Inverted 1–5 Scale: 1 = Highest (Full Weightage)  |  2 = Good  |  3 = Average  |  4 = Below Avg  |  5 = Lowest   •   Total Weightage: ${data.totalWeightage}%`
      );

      const ws3Hdr = ws3.getRow(4);
      ws3Hdr.values = ['Parameter', 'Description', 'Weightage\n(%)', 'Score 1\n(Highest)', 'Score 2\n(Good)', 'Score 3\n(Average)', 'Score 4\n(Below Avg)', 'Score 5\n(Lowest)'];
      ws3Hdr.height = 30;
      for (let col = 1; col <= 8; col++) {
        const c = ws3Hdr.getCell(col);
        c.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.headerFg } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.headerBg } };
        c.alignment = { vertical: 'middle', horizontal: col <= 2 ? 'left' : 'center', wrapText: true, indent: col <= 2 ? 1 : 0 };
        c.border = headerBottomBorder;
      }

      const ws3StartRow = 5;
      data.criteria.forEach((c, idx) => {
        const rowNum = ws3StartRow + idx;
        const row = ws3.getRow(rowNum);
        row.values = [
          c.name,
          c.description || '',
          c.weightage,
          c.score_map[1],
          c.score_map[2],
          c.score_map[3],
          c.score_map[4],
          c.score_map[5]
        ];
        const zebra = idx % 2 === 1 ? PALETTE.zebra : PALETTE.white;
        for (let col = 1; col <= 8; col++) {
          const cell = row.getCell(col);
          cell.border = thinBorder;
          cell.font = { name: 'Arial', size: 9.5, color: { argb: PALETTE.text } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
          cell.alignment = {
            vertical: 'middle',
            horizontal: col <= 2 ? 'left' : 'center',
            wrapText: col <= 2,
            indent: col <= 2 ? 1 : 0
          };
        }
        row.getCell(1).font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.text } };
        row.getCell(2).font = { name: 'Arial', size: 9, color: { argb: PALETTE.subFg } };
        row.getCell(3).font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.text } };
        for (let s = 1; s <= 5; s++) {
          const sc = row.getCell(3 + s);
          sc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SCORE_COLORS[s].bg } };
          sc.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: SCORE_COLORS[s].fg } };
        }
        row.height = calcRowHeight([
          [c.name, 42],
          [c.description, 44]
        ], 26, 14, 10);
      });

      const ws3EndRow = ws3StartRow + data.criteria.length - 1;
      if (data.criteria.length > 0) {
        const totRowNum = ws3EndRow + 1;
        const totRow = ws3.getRow(totRowNum);
        totRow.height = 24;
        ws3.mergeCells(`A${totRowNum}:B${totRowNum}`);
        totRow.getCell(1).value = 'TOTAL POINTS';
        for (let col = 1; col <= 8; col++) {
          const cell = totRow.getCell(col);
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.footerBg } };
          cell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: PALETTE.headerFg } };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FF9CA3AF' } },
            bottom: { style: 'medium', color: { argb: PALETTE.amberAccent } },
            left: { style: 'thin', color: { argb: PALETTE.borderMed } },
            right: { style: 'thin', color: { argb: PALETTE.borderMed } }
          };
          cell.alignment = { vertical: 'middle', horizontal: col === 1 ? 'right' : 'center', indent: col === 1 ? 1 : 0 };
        }
        const sumCols = [
          [3, 'C', data.criteria.reduce((a, c) => a + Number(c.weightage || 0), 0)],
          [4, 'D', data.criteria.reduce((a, c) => a + Number(c.score_map[1] || 0), 0)],
          [5, 'E', data.criteria.reduce((a, c) => a + Number(c.score_map[2] || 0), 0)],
          [6, 'F', data.criteria.reduce((a, c) => a + Number(c.score_map[3] || 0), 0)],
          [7, 'G', data.criteria.reduce((a, c) => a + Number(c.score_map[4] || 0), 0)],
          [8, 'H', data.criteria.reduce((a, c) => a + Number(c.score_map[5] || 0), 0)]
        ];
        for (const [colIdx, colL, sumVal] of sumCols) {
          totRow.getCell(colIdx).value = {
            formula: `SUM(${colL}${ws3StartRow}:${colL}${ws3EndRow})`,
            result: sumVal
          };
          totRow.getCell(colIdx).numFmt = '0';
        }
      }

      ws3.getColumn(1).width = 42;
      ws3.getColumn(2).width = 44;
      for (let i = 3; i <= 8; i++) ws3.getColumn(i).width = 14;

      const filename = `DoneIt_Variable_Pay_Ratings_${month}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      await wb.xlsx.write(res);
      res.end();
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Safe one-time / startup sync so existing rows also carry stored total_pct & is_top_performer (>80%)
  setTimeout(async () => {
    try {
      const { rows } = await db.query(
        'SELECT id FROM employee_monthly_ratings WHERE is_official = TRUE AND total_pct IS NULL'
      );
      for (const r of rows) {
        await syncRatingTotalAndTopPerformer(r.id);
      }
    } catch (err) {
      console.log('Top Performer sync note:', err.message);
    }
  }, 1500);

  return router;
}
