import { Router } from 'express';

const MONTH_RE = /^\d{4}-\d{2}$/;
const ALLOWED_STATUSES = new Set(['pending', 'in_progress', 'achieved', 'partial', 'missed']);

const getCurrentMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

const getPrevMonth = (monthStr) => {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const formatMonthLabel = (monthStr) => {
  if (!MONTH_RE.test(monthStr)) return monthStr;
  const [y, m] = monthStr.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
};

export const computeTargetAchievementPct = (actualValue, targetValue) => {
  const target = Number(targetValue) || 0;
  const actual = Number(actualValue) || 0;
  if (target <= 0) return 0;
  const raw = Math.round((actual / target) * 1000) / 10;
  return Math.max(0, raw);
};

export const computeWeightedTargetsSummary = (targets = []) => {
  if (!targets || targets.length === 0) {
    return { count: 0, totalWeight: 0, weightedPct: null, achievedCount: 0, missedCount: 0 };
  }
  let weightedSum = 0;
  let totalWeight = 0;
  let achievedCount = 0;
  let missedCount = 0;
  for (const t of targets) {
    const w = Math.max(0, Number(t.weightage) || 0);
    const pct = computeTargetAchievementPct(t.actual_value, t.target_value);
    const cappedPct = Math.min(100, pct);
    weightedSum += cappedPct * w;
    totalWeight += w;
    if (pct >= 100 || t.status === 'achieved') achievedCount++;
    if (t.status === 'missed') missedCount++;
  }
  const weightedPct = totalWeight > 0
    ? Math.round((weightedSum / totalWeight) * 10) / 10
    : Math.round((targets.reduce((s, t) => s + Math.min(100, computeTargetAchievementPct(t.actual_value, t.target_value)), 0) / targets.length) * 10) / 10;
  return { count: targets.length, totalWeight, weightedPct, achievedCount, missedCount };
};

const enrichTarget = (t) => ({
  ...t,
  target_value: Number(t.target_value) || 0,
  actual_value: Number(t.actual_value) || 0,
  weightage: Number(t.weightage) || 0,
  achievement_pct: computeTargetAchievementPct(t.actual_value, t.target_value)
});

export function createTargetsRouter({ db, auth, adminOnly, createNotification }) {
  const router = Router();

  const getTargetFlags = async (user) => {
    const isAdmin = user.role === 'admin';
    const isHR = user.role === 'hr';
    let canManageTargets = isAdmin;
    if (!isAdmin) {
      const { rows } = await db.query(
        'SELECT COALESCE(can_manage_targets, false) AS can_manage_targets FROM users WHERE id = $1',
        [user.id]
      );
      canManageTargets = !!rows[0]?.can_manage_targets;
    }
    return {
      isAdmin,
      isHR,
      canManage: isAdmin,
      canVerify: isAdmin || canManageTargets,
      canManageTargets,
      canViewAll: isAdmin || isHR || canManageTargets
    };
  };

  // ── DELEGATED TARGET VERIFIERS (Admin only) ──────────────────────────
  router.get('/verifiers', auth, adminOnly, async (req, res) => {
    try {
      const { rows } = await db.query(
        `SELECT id, name, email, role, department, COALESCE(can_manage_targets, false) AS can_manage_targets
         FROM users WHERE role != 'admin' AND COALESCE(is_active, true) = TRUE ORDER BY name ASC`
      );
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/verifiers/:userId', auth, adminOnly, async (req, res) => {
    try {
      const { userId } = req.params;
      const { can_manage_targets } = req.body;
      const { rows } = await db.query(
        `UPDATE users SET can_manage_targets = $1
         WHERE id = $2 AND role != 'admin'
         RETURNING id, name, email, role, department, COALESCE(can_manage_targets, false) AS can_manage_targets`,
        [Boolean(can_manage_targets), userId]
      );
      if (rows.length === 0) return res.status(404).json({ error: 'Non-admin user not found' });
      res.json(rows[0]);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── MY PRIVATE TARGETS (Employee sees ONLY their own monthly targets) ─
  router.get('/me', auth, async (req, res) => {
    try {
      const flags = await getTargetFlags(req.user);
      const { rows } = await db.query(
        `SELECT t.*,
                u.name AS creator_name,
                upd.name AS updated_by_name
         FROM employee_monthly_targets t
         LEFT JOIN users u ON t.created_by = u.id
         LEFT JOIN users upd ON t.updated_by = upd.id
         WHERE t.user_id = $1
         ORDER BY t.target_month DESC, t.id ASC`,
        [req.user.id]
      );

      const byMonth = {};
      for (const row of rows) {
        if (!byMonth[row.target_month]) byMonth[row.target_month] = [];
        byMonth[row.target_month].push(enrichTarget(row));
      }

      const history = Object.keys(byMonth)
        .sort((a, b) => b.localeCompare(a))
        .map(m => ({
          target_month: m,
          monthLabel: formatMonthLabel(m),
          targets: byMonth[m],
          summary: computeWeightedTargetsSummary(byMonth[m])
        }));

      res.json({
        permissions: flags,
        currentMonth: getCurrentMonth(),
        history
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── TEAM OVERVIEW (Admin & HR only — private from other employees) ────
  router.get('/overview', auth, async (req, res) => {
    try {
      const flags = await getTargetFlags(req.user);
      if (!flags.canViewAll) {
        return res.status(403).json({ error: 'Access denied: Targets are private. You can only view your own targets.' });
      }
      const month = MONTH_RE.test(req.query.month || '') ? req.query.month : getCurrentMonth();
      const prevMonth = getPrevMonth(month);

      const { rows: employees } = await db.query(
        `SELECT id, name, email, role, department, COALESCE(is_active, true) AS is_active
         FROM users
         WHERE role != 'admin'
           AND COALESCE(included_in_ratings, true) = TRUE
           AND (
             COALESCE(is_active, true) = TRUE
             OR EXISTS (
               SELECT 1 FROM employee_monthly_targets t
               WHERE t.user_id = users.id AND t.target_month = $1
             )
           )
         ORDER BY COALESCE(is_active, true) DESC, name ASC`,
        [month]
      );

      const { rows: targetRows } = await db.query(
        `SELECT t.*,
                u.name AS creator_name,
                upd.name AS updated_by_name
         FROM employee_monthly_targets t
         LEFT JOIN users u ON t.created_by = u.id
         LEFT JOIN users upd ON t.updated_by = upd.id
         WHERE t.target_month IN ($1, $2)
         ORDER BY t.id ASC`,
        [month, prevMonth]
      );

      const currByUser = {};
      const prevByUser = {};
      for (const r of targetRows) {
        const enriched = enrichTarget(r);
        if (r.target_month === month) {
          if (!currByUser[r.user_id]) currByUser[r.user_id] = [];
          currByUser[r.user_id].push(enriched);
        } else if (r.target_month === prevMonth) {
          if (!prevByUser[r.user_id]) prevByUser[r.user_id] = [];
          prevByUser[r.user_id].push(enriched);
        }
      }

      const rows = employees.map(emp => {
        const targets = currByUser[emp.id] || [];
        const prevTargets = prevByUser[emp.id] || [];
        const summary = computeWeightedTargetsSummary(targets);
        const prevSummary = computeWeightedTargetsSummary(prevTargets);
        return {
          user_id: emp.id,
          name: emp.name,
          email: emp.email,
          role: emp.role,
          department: emp.department || 'General',
          targets,
          summary,
          prevWeightedPct: prevSummary.weightedPct
        };
      });

      const withTargets = rows.filter(r => r.summary.count > 0);
      const teamAvgPct = withTargets.length > 0
        ? Math.round((withTargets.reduce((s, r) => s + (r.summary.weightedPct || 0), 0) / withTargets.length) * 10) / 10
        : null;
      const totalTargets = rows.reduce((s, r) => s + r.summary.count, 0);
      const totalAchieved = rows.reduce((s, r) => s + r.summary.achievedCount, 0);
      const below70Count = withTargets.filter(r => (r.summary.weightedPct ?? 0) < 70).length;

      res.json({
        month,
        prevMonth,
        monthLabel: formatMonthLabel(month),
        permissions: flags,
        rows,
        summary: {
          totalEmployees: rows.length,
          employeesWithTargets: withTargets.length,
          teamAvgPct,
          totalTargets,
          totalAchieved,
          below70Count
        }
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── CREATE TARGET (Admin / top management only) ──────────────────────
  router.post('/', auth, adminOnly, async (req, res) => {
    try {
      const {
        user_id,
        target_month,
        title,
        description = '',
        target_value = 100,
        actual_value = 0,
        unit = '%',
        weightage = 100,
        status = 'pending',
        admin_note = '',
        notify = true
      } = req.body;

      const targetUserId = Number(user_id);
      const titleText = String(title || '').trim();
      const targetVal = Number(target_value);
      const actualVal = Number(actual_value) || 0;
      const weightVal = Math.max(0, Math.round(Number(weightage) || 0));
      const statusVal = ALLOWED_STATUSES.has(status) ? status : 'pending';

      if (!targetUserId || !MONTH_RE.test(target_month || '') || !titleText) {
        return res.status(400).json({ error: 'Employee, month (YYYY-MM), and target title are required.' });
      }
      if (!Number.isFinite(targetVal) || targetVal <= 0) {
        return res.status(400).json({ error: 'Target value must be greater than 0.' });
      }

      const { rows: uRows } = await db.query('SELECT id, name, role FROM users WHERE id = $1', [targetUserId]);
      if (uRows.length === 0) return res.status(404).json({ error: 'Employee not found.' });
      if (uRows[0].role === 'admin') {
        return res.status(400).json({ error: 'Admin accounts are not part of employee targets.' });
      }

      const { rows } = await db.query(
        `INSERT INTO employee_monthly_targets
           (user_id, target_month, title, description, target_value, actual_value, unit, weightage, status, admin_note, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)
         RETURNING *`,
        [
          targetUserId,
          target_month,
          titleText,
          String(description || '').trim(),
          targetVal,
          Math.max(0, actualVal),
          String(unit || '%').trim() || '%',
          weightVal,
          statusVal,
          String(admin_note || '').trim(),
          req.user.id
        ]
      );

      if (notify) {
        await createNotification(
          targetUserId,
          req.user.id,
          `New target assigned for ${formatMonthLabel(target_month)}: "${titleText}" (${targetVal} ${String(unit || '%').trim() || '%'}).`
        );
      }

      res.status(201).json(enrichTarget({ ...rows[0], creator_name: req.user.name, updated_by_name: req.user.name }));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── UPDATE TARGET (Admin full edit; owner can update actual_value + employee_note only) ─
  router.put('/:id', auth, async (req, res) => {
    try {
      const targetId = Number(req.params.id);
      const { rows: existingRows } = await db.query('SELECT * FROM employee_monthly_targets WHERE id = $1', [targetId]);
      if (existingRows.length === 0) return res.status(404).json({ error: 'Target not found.' });
      const existing = existingRows[0];

      const flags = await getTargetFlags(req.user);
      const isAdmin = flags.isAdmin;
      const isOwner = Number(existing.user_id) === Number(req.user.id);
      const isDelegatedVerifier = !isAdmin && flags.canManageTargets && !isOwner;

      if (!isAdmin && !isDelegatedVerifier) {
        return res.status(403).json({
          error: isOwner
            ? 'Target progress can only be updated by Admin or an authorized target verifier.'
            : 'Access denied: You do not have permission to verify targets.'
        });
      }

      const {
        title,
        description,
        target_value,
        actual_value,
        unit,
        weightage,
        status,
        admin_note,
        notify = false
      } = req.body;

      let nextActual = existing.actual_value;
      if (actual_value !== undefined) {
        const num = Number(actual_value);
        if (!Number.isFinite(num) || num < 0) {
          return res.status(400).json({ error: 'Achieved value must be 0 or greater.' });
        }
        nextActual = num;
      }

      if (isDelegatedVerifier) {
        // Authorized verifier can update actual progress, status, and feedback note — NOT target definition/weightage
        const nextStatus = status !== undefined && ALLOWED_STATUSES.has(status) ? status : existing.status;
        const { rows } = await db.query(
          `UPDATE employee_monthly_targets
           SET actual_value = $1,
               status = $2,
               admin_note = COALESCE($3, admin_note),
               updated_by = $4,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $5
           RETURNING *`,
          [
            nextActual,
            nextStatus,
            admin_note !== undefined ? String(admin_note).trim() : null,
            req.user.id,
            targetId
          ]
        );
        if (notify) {
          const pct = computeTargetAchievementPct(nextActual, existing.target_value);
          await createNotification(
            existing.user_id,
            req.user.id,
            `Target progress verified for ${formatMonthLabel(existing.target_month)}: "${existing.title}" (${pct}%).`
          );
        }
        return res.json(enrichTarget({ ...rows[0], updated_by_name: req.user.name }));
      }

      // Admin full update
      const nextTargetVal = target_value !== undefined ? Number(target_value) : existing.target_value;
      if (!Number.isFinite(nextTargetVal) || nextTargetVal <= 0) {
        return res.status(400).json({ error: 'Target value must be greater than 0.' });
      }
      const nextStatus = status !== undefined && ALLOWED_STATUSES.has(status) ? status : existing.status;
      const nextWeight = weightage !== undefined ? Math.max(0, Math.round(Number(weightage) || 0)) : existing.weightage;
      const nextTitle = title !== undefined ? String(title).trim() : existing.title;
      if (!nextTitle) return res.status(400).json({ error: 'Target title cannot be empty.' });

      const { rows } = await db.query(
        `UPDATE employee_monthly_targets
         SET title = $1,
             description = COALESCE($2, description),
             target_value = $3,
             actual_value = $4,
             unit = COALESCE($5, unit),
             weightage = $6,
             status = $7,
             admin_note = COALESCE($8, admin_note),
             updated_by = $9,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $10
         RETURNING *`,
        [
          nextTitle,
          description !== undefined ? String(description).trim() : null,
          nextTargetVal,
          nextActual,
          unit !== undefined ? (String(unit).trim() || '%') : null,
          nextWeight,
          nextStatus,
          admin_note !== undefined ? String(admin_note).trim() : null,
          req.user.id,
          targetId
        ]
      );

      if (notify) {
        const pct = computeTargetAchievementPct(nextActual, nextTargetVal);
        await createNotification(
          existing.user_id,
          req.user.id,
          `Target updated for ${formatMonthLabel(existing.target_month)}: "${nextTitle}" (${pct}%).`
        );
      }

      res.json(enrichTarget({ ...rows[0], updated_by_name: req.user.name }));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── DELETE TARGET (Admin only) ───────────────────────────────────────
  router.delete('/:id', auth, adminOnly, async (req, res) => {
    try {
      const { rowCount } = await db.query('DELETE FROM employee_monthly_targets WHERE id = $1', [req.params.id]);
      if (rowCount === 0) return res.status(404).json({ error: 'Target not found.' });
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── COPY PREVIOUS MONTH TARGETS (Admin only — resets actuals to 0) ───
  router.post('/copy-month', auth, adminOnly, async (req, res) => {
    const client = await db.getClient();
    try {
      const { from_month, to_month, user_id } = req.body;
      if (!MONTH_RE.test(from_month || '') || !MONTH_RE.test(to_month || '')) {
        return res.status(400).json({ error: 'Valid from_month and to_month (YYYY-MM) are required.' });
      }
      if (from_month === to_month) {
        return res.status(400).json({ error: 'Source and destination months must be different.' });
      }

      const params = [from_month];
      let filterSql = '';
      if (user_id) {
        params.push(Number(user_id));
        filterSql = ` AND t.user_id = $2`;
      }

      const { rows: srcRows } = await client.query(
        `SELECT t.user_id, t.title, t.description, t.target_value, t.unit, t.weightage
         FROM employee_monthly_targets t
         JOIN users u ON u.id = t.user_id
         WHERE t.target_month = $1 AND u.role != 'admin' AND COALESCE(u.included_in_ratings, true) = TRUE${filterSql}
         ORDER BY t.id ASC`,
        params
      );

      if (srcRows.length === 0) {
        return res.status(400).json({ error: `No targets found in ${formatMonthLabel(from_month)} to copy.` });
      }

      await client.query('BEGIN');
      let copiedCount = 0;
      for (const s of srcRows) {
        const { rows: dup } = await client.query(
          'SELECT id FROM employee_monthly_targets WHERE user_id = $1 AND target_month = $2 AND LOWER(title) = LOWER($3)',
          [s.user_id, to_month, s.title]
        );
        if (dup.length > 0) continue;
        await client.query(
          `INSERT INTO employee_monthly_targets
             (user_id, target_month, title, description, target_value, actual_value, unit, weightage, status, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, 0, $6, $7, 'pending', $8, $8)`,
          [s.user_id, to_month, s.title, s.description || '', s.target_value, s.unit || '%', s.weightage || 100, req.user.id]
        );
        copiedCount++;
      }
      await client.query('COMMIT');

      res.json({ success: true, copiedCount, skippedCount: srcRows.length - copiedCount });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      res.status(500).json({ error: err.message });
    } finally {
      client.release();
    }
  });

  return router;
}
