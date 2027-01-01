import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import db from './db.js';
import { createRatingsRouter } from './ratingsRoutes.js';
import { createTargetsRouter } from './targetsRoutes.js';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'doneit-super-secret-key-2026';

// Multer storage setup for site documents
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(process.cwd(), 'uploads', 'site_documents');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const uniqueName = `doc_${Date.now()}_${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, uniqueName);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 } // 15MB max
});

const getGroupAssignees = async (parentId, currentTaskId) => {
  const pid = parentId || currentTaskId;
  if (!pid) return { names: [], ids: [] };
  const { rows } = await db.query(`
    SELECT t.assignee_id, u.name
    FROM tasks t
    JOIN users u ON t.assignee_id = u.id
    WHERE t.parent_id = $1 OR t.id = $2
  `, [pid, pid]);

  const names = [];
  const ids = [];
  const seenIds = new Set();
  for (const r of rows) {
    if (r.assignee_id && !seenIds.has(r.assignee_id)) {
      seenIds.add(r.assignee_id);
      names.push(r.name);
      ids.push(r.assignee_id);
    }
  }
  return { names, ids };
};

const enrichTask = async (task) => {
  if (!task) return;
  const group = await getGroupAssignees(task.parent_id, task.id);
  task.group_assignees = group.names;
  task.group_assignee_ids = group.ids;
};

router.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// O(1) in-memory cache of users marked as Left (is_active = FALSE)
const inactiveUserIds = new Set();
const loadInactiveUsers = async () => {
  try {
    const { rows } = await db.query('SELECT id FROM users WHERE COALESCE(is_active, TRUE) = FALSE');
    inactiveUserIds.clear();
    for (const r of rows) inactiveUserIds.add(Number(r.id));
  } catch (err) {
    console.log('loadInactiveUsers note:', err.message);
  }
};
setTimeout(loadInactiveUsers, 800);

const auth = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }
  try {
    const decoded = jwt.verify(header.split(' ')[1], JWT_SECRET);
    if (inactiveUserIds.has(Number(decoded.id))) {
      return res.status(403).json({ error: 'This account has been marked as Left / inactive. Contact Admin.' });
    }
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
};

const adminOnly = (req, res, next) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
};

let sseClients = [];

const createNotification = async (recipientId, updaterId, message, taskId = null, leadId = null, projectId = null) => {
  if (!recipientId || Number(recipientId) === Number(updaterId)) return;
  if (inactiveUserIds.has(Number(recipientId))) return;
  try {
    // Deduplication check: prevent identical notification within 2 minutes or unread duplicate
    const { rows: existing } = await db.query(`
      SELECT id FROM notifications 
      WHERE user_id = $1 AND message = $2 
        AND COALESCE(task_id, 0) = COALESCE($3, 0)
        AND COALESCE(lead_id, 0) = COALESCE($4, 0)
        AND COALESCE(project_id, 0) = COALESCE($5, 0)
        AND (created_at > NOW() - INTERVAL '2 minutes' OR is_read = 0)
      LIMIT 1
    `, [recipientId, message, taskId, leadId, projectId]);

    if (existing && existing.length > 0) {
      console.log(`[Notification Deduplication] Skipping duplicate notification for user ${recipientId}: "${message}"`);
      return;
    }

    const result = await db.query(
      "INSERT INTO notifications (user_id, message, task_id, lead_id, project_id) VALUES ($1, $2, $3, $4, $5) RETURNING *",
      [recipientId, message, taskId || null, leadId || null, projectId || null]
    );
    const notificationId = result.rows[0].id;

    const { rows } = await db.query(`
      SELECT n.*, t.title as task_title, l.title as lead_title, p.name as project_name
      FROM notifications n
      LEFT JOIN tasks t ON n.task_id = t.id
      LEFT JOIN sales_leads l ON n.lead_id = l.id
      LEFT JOIN projects p ON n.project_id = p.id
      WHERE n.id = $1
    `, [notificationId]);
    const notification = rows[0];

    console.log(`[Notification SSE Broadcast] sending to recipient user id: ${recipientId}`);
    const clients = sseClients.filter(c => Number(c.userId) === Number(recipientId));
    clients.forEach(client => {
      try {
        client.res.write(`data: ${JSON.stringify(notification)}\n\n`);
      } catch (err) {
        console.error("SSE client write error:", err);
      }
    });
  } catch (err) {
    console.error(`Error sending notification to user ${recipientId}:`, err);
  }
};

const notifyRelevantUsers = async (updaterId, message, taskId, extraRecipientIds = [], excludeRecipientIds = []) => {
  try {
    console.log(`[Notification Triggered] message: "${message}", taskId: ${taskId}`);
    const recipientIds = new Set();
    const excludeSet = new Set((excludeRecipientIds || []).map(Number));

    // 1. All High-Level Leadership (Admins and Managers)
    const { rows: leaders } = await db.query("SELECT id FROM users WHERE role IN ('admin', 'manager')");
    leaders.forEach(l => recipientIds.add(l.id));

    // 2. Fetch task assignee, creator, verifier, group co-assignees, and department details
    const { rows: taskRows } = await db.query(`
      SELECT t.assignee_id, t.creator_id, t.verifier_id, t.parent_id, u.department as assignee_dept
      FROM tasks t
      LEFT JOIN users u ON t.assignee_id = u.id
      WHERE t.id = $1
    `, [taskId]);
    const taskDetails = taskRows[0];

    if (taskDetails) {
      // Add assignee
      if (taskDetails.assignee_id) {
        recipientIds.add(taskDetails.assignee_id);
      }
      // Add creator
      if (taskDetails.creator_id) {
        recipientIds.add(taskDetails.creator_id);
      }
      // Add verifier
      if (taskDetails.verifier_id) {
        recipientIds.add(taskDetails.verifier_id);
      }
      // Add all group co-assignees if group task
      if (taskDetails.parent_id) {
        const { rows: groupRows } = await db.query(
          "SELECT assignee_id FROM tasks WHERE (id = $1 OR parent_id = $1) AND assignee_id IS NOT NULL",
          [taskDetails.parent_id]
        );
        groupRows.forEach(g => recipientIds.add(g.assignee_id));
      }
      // Add department manager
      if (taskDetails.assignee_dept) {
        const { rows: managers } = await db.query(
          "SELECT id FROM users WHERE role = 'manager' AND department = $1",
          [taskDetails.assignee_dept]
        );
        managers.forEach(m => recipientIds.add(m.id));
      }
    }

    // 3. Add extra recipients (e.g. parsed mentions)
    extraRecipientIds.forEach(id => recipientIds.add(id));

    // Send notification to all collected unique IDs (excluding updater and excludeSet)
    for (const recipientId of recipientIds) {
      if (excludeSet.has(Number(recipientId))) continue;
      await createNotification(recipientId, updaterId, message, taskId);
    }
  } catch (err) {
    console.error("Error sending notifications to relevant users:", err);
  }
};

const adminOrManager = (req, res, next) => {
  if (req.user.role !== 'admin' && req.user.role !== 'manager') {
    return res.status(403).json({ error: 'Admin or Manager access required' });
  }
  next();
};

// ─── AUTH ───────────────────────────────────────────────────────
router.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password required' });
    }
    const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    const user = rows[0];
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    if (user.is_active === false) {
      inactiveUserIds.add(Number(user.id));
      return res.status(403).json({ error: 'This account has been marked as Left / inactive. Contact Admin.' });
    }
    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, name: user.name },
      JWT_SECRET,
      { expiresIn: '24h' }
    );
    const { password_hash, ...profile } = user;
    res.json({ token, user: profile });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/auth/me', auth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT id, name, email, role, department, avatar_url,
        can_access_nirantar, can_access_saksham,
        COALESCE(can_access_upakaram, false) as can_access_upakaram,
        COALESCE(can_access_sales, false) as can_access_sales,
        COALESCE(can_access_general_leads, true) as can_access_general_leads,
        COALESCE(can_access_order_lakshya, true) as can_access_order_lakshya,
        COALESCE(can_access_billing_lakshya, true) as can_access_billing_lakshya,
        COALESCE(can_access_collection_lakshya, true) as can_access_collection_lakshya,
        COALESCE(is_super_admin, false) as is_super_admin,
        COALESCE(can_create_tasks, true) as can_create_tasks,
        COALESCE(can_edit_tasks, true) as can_edit_tasks,
        COALESCE(can_delete_tasks, false) as can_delete_tasks,
        COALESCE(can_verify_tasks, false) as can_verify_tasks,
        COALESCE(can_manage_users, false) as can_manage_users,
        COALESCE(can_manage_projects, false) as can_manage_projects,
        COALESCE(can_manage_ratings, false) as can_manage_ratings,
        COALESCE(can_manage_targets, false) as can_manage_targets,
        COALESCE(included_in_ratings, true) as included_in_ratings,
        COALESCE(can_view_tech_profiles, role NOT IN ('sales_manager', 'sales_executive')) as can_view_tech_profiles,
        COALESCE(can_view_sales_profiles, role IN ('admin', 'sales_manager', 'sales_executive')) as can_view_sales_profiles,
        COALESCE(is_active, true) as is_active,
        left_at,
        COALESCE(left_reason, '') as left_reason,
        created_at
      FROM users WHERE id = $1
    `, [req.user.id]);
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/auth/change-password', auth, async (req, res) => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'Current and new password required' });
    }

    const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const user = rows[0];
    if (!user) return res.status(404).json({ error: 'User not found' });

    if (!bcrypt.compareSync(current_password, user.password_hash)) {
      return res.status(400).json({ error: 'Incorrect current password' });
    }

    const newHash = bcrypt.hashSync(new_password, 10);
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [newHash, req.user.id]);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin toggle permissions endpoint
router.put('/users/:id/permissions', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    
    // Target user check
    const { rows: targetUserRows } = await db.query('SELECT is_super_admin FROM users WHERE id = $1', [id]);
    const targetUser = targetUserRows[0];
    if (!targetUser) return res.status(404).json({ error: 'User not found' });

    // Requesting user check
    const { rows: reqUserRows } = await db.query('SELECT is_super_admin FROM users WHERE id = $1', [req.user.id]);
    const isReqSuperAdmin = !!(reqUserRows[0] && reqUserRows[0].is_super_admin);

    if (targetUser.is_super_admin && !isReqSuperAdmin) {
      return res.status(403).json({ error: 'Super Admin permissions can only be modified by Super Admin' });
    }

    const {
      can_access_nirantar, can_access_saksham, can_access_upakaram, can_access_sales,
      can_access_general_leads, can_access_order_lakshya, can_access_billing_lakshya, can_access_collection_lakshya,
      can_create_tasks, can_edit_tasks, can_delete_tasks, can_verify_tasks, can_manage_users, can_manage_projects,
      can_manage_ratings, can_manage_targets, included_in_ratings,
      can_view_tech_profiles, can_view_sales_profiles,
      is_super_admin
    } = req.body;

    const newIsSuperAdmin = isReqSuperAdmin && is_super_admin !== undefined ? Boolean(is_super_admin) : targetUser.is_super_admin;

    await db.query(`
      UPDATE users
      SET can_access_nirantar = COALESCE($1, can_access_nirantar),
          can_access_saksham = COALESCE($2, can_access_saksham),
          can_access_upakaram = COALESCE($3, can_access_upakaram),
          can_access_sales = COALESCE($4, can_access_sales),
          can_access_general_leads = COALESCE($5, can_access_general_leads),
          can_access_order_lakshya = COALESCE($6, can_access_order_lakshya),
          can_access_billing_lakshya = COALESCE($7, can_access_billing_lakshya),
          can_access_collection_lakshya = COALESCE($8, can_access_collection_lakshya),
          can_create_tasks = COALESCE($9, can_create_tasks),
          can_edit_tasks = COALESCE($10, can_edit_tasks),
          can_delete_tasks = COALESCE($11, can_delete_tasks),
          can_verify_tasks = COALESCE($12, can_verify_tasks),
          can_manage_users = COALESCE($13, can_manage_users),
          can_manage_projects = COALESCE($14, can_manage_projects),
          is_super_admin = $15,
          can_view_tech_profiles = COALESCE($16, can_view_tech_profiles),
          can_view_sales_profiles = COALESCE($17, can_view_sales_profiles),
          can_manage_ratings = COALESCE($18, can_manage_ratings),
          can_manage_targets = COALESCE($19, can_manage_targets),
          included_in_ratings = COALESCE($20, included_in_ratings)
      WHERE id = $21
    `, [
      can_access_nirantar !== undefined ? Boolean(can_access_nirantar) : null,
      can_access_saksham !== undefined ? Boolean(can_access_saksham) : null,
      can_access_upakaram !== undefined ? Boolean(can_access_upakaram) : null,
      can_access_sales !== undefined ? Boolean(can_access_sales) : null,
      can_access_general_leads !== undefined ? Boolean(can_access_general_leads) : null,
      can_access_order_lakshya !== undefined ? Boolean(can_access_order_lakshya) : null,
      can_access_billing_lakshya !== undefined ? Boolean(can_access_billing_lakshya) : null,
      can_access_collection_lakshya !== undefined ? Boolean(can_access_collection_lakshya) : null,
      can_create_tasks !== undefined ? Boolean(can_create_tasks) : null,
      can_edit_tasks !== undefined ? Boolean(can_edit_tasks) : null,
      can_delete_tasks !== undefined ? Boolean(can_delete_tasks) : null,
      can_verify_tasks !== undefined ? Boolean(can_verify_tasks) : null,
      can_manage_users !== undefined ? Boolean(can_manage_users) : null,
      can_manage_projects !== undefined ? Boolean(can_manage_projects) : null,
      Boolean(newIsSuperAdmin),
      can_view_tech_profiles !== undefined ? Boolean(can_view_tech_profiles) : null,
      can_view_sales_profiles !== undefined ? Boolean(can_view_sales_profiles) : null,
      can_manage_ratings !== undefined ? Boolean(can_manage_ratings) : null,
      can_manage_targets !== undefined ? Boolean(can_manage_targets) : null,
      included_in_ratings !== undefined ? Boolean(included_in_ratings) : null,
      id
    ]);

    const { rows } = await db.query(`
      SELECT id, name, email, role, department, 
        can_access_nirantar, can_access_saksham, can_access_upakaram, can_access_sales, 
        can_access_general_leads, can_access_order_lakshya, can_access_billing_lakshya, can_access_collection_lakshya,
        is_super_admin, can_create_tasks, can_edit_tasks, can_delete_tasks, can_verify_tasks, can_manage_users, can_manage_projects,
        can_manage_ratings, can_manage_targets, included_in_ratings,
        can_view_tech_profiles, can_view_sales_profiles
      FROM users WHERE id = $1
    `, [id]);
    res.json({ success: true, user: rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── USERS ──────────────────────────────────────────────────────
const ALLOWED_ROLES = [
  'admin', 'manager', 'site_manager',
  'software_engineer', 'electronics_engineer', 'mechanical_engineer', 'production_engineer',
  'intern', 'hr', 'employee', 'sales_manager', 'sales_executive'
];

router.get('/employees', auth, async (req, res) => {
  try {
    const activeOnly = req.query.active_only === 'true';
    const { rows: users } = await db.query(`
      SELECT u.id, u.name, u.email, u.role, u.department, u.avatar_url, u.mentor_id, m.name as mentor_name,
        COALESCE(u.is_active, true) as is_active,
        u.left_at,
        COALESCE(u.left_reason, '') as left_reason,
        COALESCE(u.can_access_nirantar, false) as can_access_nirantar,
        COALESCE(u.can_access_saksham, false) as can_access_saksham,
        COALESCE(u.can_access_upakaram, false) as can_access_upakaram,
        COALESCE(u.can_access_sales, false) as can_access_sales,
        COALESCE(u.can_access_general_leads, true) as can_access_general_leads,
        COALESCE(u.can_access_order_lakshya, true) as can_access_order_lakshya,
        COALESCE(u.can_access_billing_lakshya, true) as can_access_billing_lakshya,
        COALESCE(u.can_access_collection_lakshya, true) as can_access_collection_lakshya,
        COALESCE(u.is_super_admin, false) as is_super_admin,
        COALESCE(u.can_create_tasks, true) as can_create_tasks,
        COALESCE(u.can_edit_tasks, true) as can_edit_tasks,
        COALESCE(u.can_delete_tasks, false) as can_delete_tasks,
        COALESCE(u.can_verify_tasks, false) as can_verify_tasks,
        COALESCE(u.can_manage_users, false) as can_manage_users,
        COALESCE(u.can_manage_projects, false) as can_manage_projects,
        COALESCE(u.can_manage_ratings, false) as can_manage_ratings,
        COALESCE(u.can_manage_targets, false) as can_manage_targets,
        COALESCE(u.included_in_ratings, true) as included_in_ratings,
        COALESCE(u.can_view_tech_profiles, u.role NOT IN ('sales_manager', 'sales_executive')) as can_view_tech_profiles,
        COALESCE(u.can_view_sales_profiles, u.role IN ('admin', 'sales_manager', 'sales_executive')) as can_view_sales_profiles,
        u.manual_training_level,
        u.created_at,
        (
          SELECT COUNT(DISTINCT t.id)
          FROM tasks t
          WHERE t.assignee_id = u.id
        ) as task_count,
        (
          SELECT COUNT(DISTINCT t.id)
          FROM tasks t
          WHERE t.assignee_id = u.id AND t.status = 'completed'
        ) as completed_task_count,
        COALESCE(
          (
            SELECT ROUND(AVG(
              CASE 
                WHEN t.status = 'completed' THEN 100
                WHEN t.status = 'under_review' THEN 90
                ELSE COALESCE(t.progress_percent, 0)
              END
            ), 0)
            FROM tasks t
            WHERE t.assignee_id = u.id
          ), 0
        ) as avg_progress,
        (
          SELECT COUNT(DISTINCT t.id)
          FROM tasks t
          WHERE (t.assignee_id = u.id OR t.completed_by = u.id)
            AND LOWER(COALESCE(t.pillar, '')) = 'saksham'
            AND t.status = 'completed'
        ) as completed_saksham_count
      FROM users u
      LEFT JOIN users m ON u.mentor_id = m.id
      ${activeOnly ? 'WHERE COALESCE(u.is_active, true) = TRUE' : ''}
      ORDER BY COALESCE(u.is_active, true) DESC, u.name
    `);

    const formattedUsers = users.map(u => {
      const completedCount = parseInt(u.completed_saksham_count || 0, 10);
      let calculatedLevel = 'Beginner';
      if (completedCount >= 8) calculatedLevel = 'Expert';
      else if (completedCount >= 4) calculatedLevel = 'Advanced';
      else if (completedCount >= 1) calculatedLevel = 'Intermediate';

      const effectiveLevel = (u.manual_training_level && u.manual_training_level !== 'Auto')
        ? u.manual_training_level
        : calculatedLevel;

      return {
        ...u,
        completed_saksham_count: completedCount,
        training_level: effectiveLevel,
        calculated_training_level: calculatedLevel,
        is_manual_level: !!(u.manual_training_level && u.manual_training_level !== 'Auto')
      };
    });

    res.json(formattedUsers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/employees/:id/training-level', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { training_level } = req.body;
    if (req.user.role !== 'admin' && req.user.role !== 'manager') {
      return res.status(403).json({ error: 'Only Admin or Manager can update employee training level' });
    }
    const valToStore = (training_level === 'Auto' || !training_level) ? null : training_level;
    await db.query('UPDATE users SET manual_training_level = $1 WHERE id = $2', [valToStore, id]);
    res.json({ success: true, manual_training_level: valToStore });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/users', auth, adminOnly, async (req, res) => {
  try {
    const { name, email, password, role, department, mentor_id } = req.body;
    if (!name || !email || !password || !role) {
      return res.status(400).json({ error: 'Name, email, password, and role required' });
    }
    if (!ALLOWED_ROLES.includes(role)) {
      return res.status(400).json({ error: `Role must be one of: ${ALLOWED_ROLES.join(', ')}` });
    }
    const { rows: existingRows } = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existingRows[0]) {
      return res.status(409).json({ error: 'Email already exists' });
    }
    const hash = bcrypt.hashSync(password, 10);
    const result = await db.query(
      'INSERT INTO users (name, email, password_hash, role, department, mentor_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [name, email, hash, role, department || 'General', mentor_id ? Number(mentor_id) : null]
    );

    const { rows: userRows } = await db.query(`
      SELECT u.id, u.name, u.email, u.role, u.department, u.avatar_url, u.mentor_id, m.name as mentor_name, u.created_at
      FROM users u
      LEFT JOIN users m ON u.mentor_id = m.id
      WHERE u.id = $1
    `, [result.rows[0].id]);
    res.status(201).json(userRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/users/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, email, password, role, department, mentor_id, can_access_sales } = req.body;
    if (!name || !email || !role) {
      return res.status(400).json({ error: 'Name, email, and role are required' });
    }
    if (!ALLOWED_ROLES.includes(role)) {
      return res.status(400).json({ error: `Role must be one of: ${ALLOWED_ROLES.join(', ')}` });
    }

    const { rows: conflictRows } = await db.query('SELECT id FROM users WHERE email = $1 AND id != $2', [email, id]);
    if (conflictRows[0]) {
      return res.status(409).json({ error: 'Email already in use' });
    }

    const targetMentorId = mentor_id ? Number(mentor_id) : null;
    const salesAccessVal = can_access_sales !== undefined ? Boolean(can_access_sales) : null;

    if (password && password.trim() !== '') {
      const hash = bcrypt.hashSync(password, 10);
      await db.query(`
        UPDATE users
        SET name = $1, email = $2, password_hash = $3, role = $4, department = $5, mentor_id = $6,
            can_access_sales = COALESCE($7, can_access_sales)
        WHERE id = $8
      `, [name, email, hash, role, department || 'General', targetMentorId, salesAccessVal, id]);
    } else {
      await db.query(`
        UPDATE users
        SET name = $1, email = $2, role = $3, department = $4, mentor_id = $5,
            can_access_sales = COALESCE($6, can_access_sales)
        WHERE id = $7
      `, [name, email, role, department || 'General', targetMentorId, salesAccessVal, id]);
    }

    const { rows: updatedRows } = await db.query(`
      SELECT u.id, u.name, u.email, u.role, u.department, u.avatar_url, u.mentor_id, m.name as mentor_name,
        COALESCE(u.can_access_sales, false) as can_access_sales,
        COALESCE(u.can_access_nirantar, false) as can_access_nirantar,
        COALESCE(u.can_access_saksham, false) as can_access_saksham,
        COALESCE(u.can_access_upakaram, false) as can_access_upakaram,
        COALESCE(u.can_access_general_leads, true) as can_access_general_leads,
        COALESCE(u.can_access_order_lakshya, true) as can_access_order_lakshya,
        COALESCE(u.can_access_billing_lakshya, true) as can_access_billing_lakshya,
        COALESCE(u.can_access_collection_lakshya, true) as can_access_collection_lakshya,
        u.created_at
      FROM users u
      LEFT JOIN users m ON u.mentor_id = m.id
      WHERE u.id = $1
    `, [id]);
    if (!updatedRows[0]) return res.status(404).json({ error: 'User not found' });
    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Mark User as Left / Reactivate (Admin only, zero data loss!) ──────
router.put('/users/:id/status', auth, adminOnly, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    const { is_active, left_reason = '', left_at = null } = req.body;
    if (typeof is_active !== 'boolean') {
      return res.status(400).json({ error: 'is_active (boolean) is required' });
    }
    if (!targetId) return res.status(400).json({ error: 'Invalid user ID' });

    const { rows: targetRows } = await db.query(
      'SELECT id, name, role, COALESCE(is_super_admin, false) AS is_super_admin, COALESCE(is_active, true) AS is_active FROM users WHERE id = $1',
      [targetId]
    );
    if (targetRows.length === 0) return res.status(404).json({ error: 'User not found' });
    const target = targetRows[0];

    if (!is_active) {
      if (targetId === Number(req.user.id)) {
        return res.status(400).json({ error: 'You cannot mark your own account as Left.' });
      }
      if (target.is_super_admin) {
        return res.status(400).json({ error: 'The Super Admin account cannot be marked as Left.' });
      }
      if (target.role === 'admin') {
        const { rows: admCount } = await db.query(
          "SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin' AND COALESCE(is_active, true) = TRUE"
        );
        if ((admCount[0]?.cnt || 0) <= 1) {
          return res.status(400).json({ error: 'Cannot mark the last active Admin as Left.' });
        }
      }
    }

    const validLeftAt = !is_active && left_at && /^\d{4}-\d{2}-\d{2}/.test(String(left_at))
      ? String(left_at)
      : null;

    const { rows: updatedRows } = await db.query(
      is_active
        ? `UPDATE users
           SET is_active = TRUE, left_at = NULL, left_reason = ''
           WHERE id = $1
           RETURNING id, name, email, role, department, is_active, left_at, left_reason`
        : `UPDATE users
           SET is_active = FALSE,
               left_at = COALESCE($2::timestamp, CURRENT_TIMESTAMP),
               left_reason = $3
           WHERE id = $1
           RETURNING id, name, email, role, department, is_active, left_at, left_reason`,
      is_active ? [targetId] : [targetId, validLeftAt, String(left_reason || '').trim()]
    );

    if (!is_active) {
      inactiveUserIds.add(targetId);
      const openClients = sseClients.filter(c => Number(c.userId) === targetId);
      sseClients = sseClients.filter(c => Number(c.userId) !== targetId);
      for (const c of openClients) {
        try { c.res.end(); } catch {}
      }
    } else {
      inactiveUserIds.delete(targetId);
    }

    res.json({ success: true, user: updatedRows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/users/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    if (parseInt(id) === req.user.id) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }
    const { rows: targetUserRows } = await db.query('SELECT is_super_admin FROM users WHERE id = $1', [id]);
    if (targetUserRows[0] && targetUserRows[0].is_super_admin) {
      return res.status(403).json({ error: 'Super Admin account cannot be deleted' });
    }
    const result = await db.query('DELETE FROM users WHERE id = $1', [id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'User not found' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── EMPLOYEE ADMIN NOTES / FEEDBACK ─────────────────────────────
// View feedback notes: Allowed for Admins or the target employee themselves
router.get('/employees/:id/admin-notes', auth, async (req, res) => {
  try {
    const targetUserId = parseInt(req.params.id, 10);
    if (isNaN(targetUserId)) {
      return res.status(400).json({ error: 'Invalid employee ID' });
    }

    // Privacy rule: Admins can view any employee's feedback; employees/managers can only view their own
    if (req.user.role !== 'admin' && req.user.id !== targetUserId) {
      return res.status(403).json({ error: 'Access denied: You can only view your own feedback' });
    }

    const { rows: notes } = await db.query(`
      SELECT n.id, n.user_id, n.admin_id, n.note_text, n.category, n.created_at, n.updated_at,
             u.name as admin_name, u.email as admin_email, u.avatar_url as admin_avatar, u.role as admin_role
      FROM employee_admin_notes n
      LEFT JOIN users u ON n.admin_id = u.id
      WHERE n.user_id = $1
      ORDER BY n.created_at DESC
    `, [targetUserId]);

    res.json(notes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create feedback note: Any Admin (Admin, CEO, Director) can post feedback
router.post('/employees/:id/admin-notes', auth, adminOnly, async (req, res) => {
  try {
    const targetUserId = parseInt(req.params.id, 10);
    const { note_text, category = 'general' } = req.body;

    if (!note_text || !note_text.trim()) {
      return res.status(400).json({ error: 'Feedback note text is required' });
    }

    // Verify recipient employee exists
    const { rows: userRows } = await db.query('SELECT id, name FROM users WHERE id = $1', [targetUserId]);
    if (userRows.length === 0) {
      return res.status(404).json({ error: 'Target employee not found' });
    }

    const { rows: inserted } = await db.query(`
      INSERT INTO employee_admin_notes (user_id, admin_id, note_text, category)
      VALUES ($1, $2, $3, $4)
      RETURNING *
    `, [targetUserId, req.user.id, note_text.trim(), category || 'general']);

    // Send private notification strictly to the recipient employee (never broadcasted to others)
    await createNotification(
      targetUserId,
      req.user.id,
      `${req.user.name} shared personal feedback with you.`
    );

    const { rows: fullNote } = await db.query(`
      SELECT n.id, n.user_id, n.admin_id, n.note_text, n.category, n.created_at, n.updated_at,
             u.name as admin_name, u.email as admin_email, u.avatar_url as admin_avatar, u.role as admin_role
      FROM employee_admin_notes n
      LEFT JOIN users u ON n.admin_id = u.id
      WHERE n.id = $1
    `, [inserted[0].id]);

    res.status(201).json(fullNote[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Edit feedback note: Any Admin can edit
router.put('/employees/:id/admin-notes/:noteId', auth, adminOnly, async (req, res) => {
  try {
    const targetUserId = parseInt(req.params.id, 10);
    const noteId = parseInt(req.params.noteId, 10);
    const { note_text, category } = req.body;

    if (!note_text || !note_text.trim()) {
      return res.status(400).json({ error: 'Feedback note text is required' });
    }

    const { rows: updated } = await db.query(`
      UPDATE employee_admin_notes
      SET note_text = $1, 
          category = COALESCE($2, category),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $3 AND user_id = $4
      RETURNING *
    `, [note_text.trim(), category, noteId, targetUserId]);

    if (updated.length === 0) {
      return res.status(404).json({ error: 'Feedback note not found' });
    }

    const { rows: fullNote } = await db.query(`
      SELECT n.id, n.user_id, n.admin_id, n.note_text, n.category, n.created_at, n.updated_at,
             u.name as admin_name, u.email as admin_email, u.avatar_url as admin_avatar, u.role as admin_role
      FROM employee_admin_notes n
      LEFT JOIN users u ON n.admin_id = u.id
      WHERE n.id = $1
    `, [noteId]);

    res.json(fullNote[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete feedback note: ONLY Main Admin (is_super_admin = true) can delete
router.delete('/employees/:id/admin-notes/:noteId', auth, adminOnly, async (req, res) => {
  try {
    // Strictly verify if requesting user is the Main Admin (is_super_admin = true)
    const { rows: reqUserRows } = await db.query('SELECT is_super_admin FROM users WHERE id = $1', [req.user.id]);
    const isSuperAdmin = !!(reqUserRows[0] && reqUserRows[0].is_super_admin);

    if (!isSuperAdmin) {
      return res.status(403).json({ error: 'Permission denied: Only the Main Admin can delete feedback comments.' });
    }

    const targetUserId = parseInt(req.params.id, 10);
    const noteId = parseInt(req.params.noteId, 10);

    const { rowCount } = await db.query(`
      DELETE FROM employee_admin_notes
      WHERE id = $1 AND user_id = $2
    `, [noteId, targetUserId]);

    if (rowCount === 0) {
      return res.status(404).json({ error: 'Feedback note not found' });
    }

    res.json({ success: true, message: 'Feedback note deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── TASKS ──────────────────────────────────────────────────────
router.get('/tasks/quota', auth, async (req, res) => {
  try {
    if (['admin', 'manager', 'site_manager'].includes(req.user.role)) {
      return res.json({ role: req.user.role, isRestricted: false });
    }
    const { rows: weekRows } = await db.query(`
      SELECT COUNT(*) as count FROM tasks 
      WHERE creator_id = $1 AND created_at >= DATE_TRUNC('week', CURRENT_TIMESTAMP)
    `, [req.user.id]);
    const { rows: monthRows } = await db.query(`
      SELECT COUNT(*) as count FROM tasks 
      WHERE creator_id = $1 AND created_at >= DATE_TRUNC('month', CURRENT_TIMESTAMP)
    `, [req.user.id]);

    const weekCount = parseInt(weekRows[0]?.count || '0', 10);
    const monthCount = parseInt(monthRows[0]?.count || '0', 10);

    res.json({
      role: req.user.role,
      isRestricted: true,
      weekCount,
      weekLimit: 2,
      monthCount,
      monthLimit: 10,
      canCreate: weekCount < 2 && monthCount < 10
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/tasks', auth, async (req, res) => {
  try {
    console.log("Tasks GET Request query:", req.query, "user role:", req.user.role, "user id:", req.user.id);
    let sql = `
      SELECT t.*, 
        u.name as assignee_name, u.email as assignee_email, u.mentor_id as assignee_mentor_id, u.role as assignee_role,
        m.name as mentor_name,
        c.name as creator_name, c.role as creator_role, c.department as creator_department, 
        e.name as last_edited_by_name,
        v.name as verifier_name, v.role as verifier_role, v.department as verifier_department,
        hl.name as hiring_lead_name, hl.role as hiring_lead_role,
        comp.name as completer_name,
        hsu.name as hiring_stage_updater_name,
        p.name as project_name
      FROM tasks t
      LEFT JOIN users u ON t.assignee_id = u.id
      LEFT JOIN users m ON u.mentor_id = m.id
      LEFT JOIN users c ON t.creator_id = c.id
      LEFT JOIN users e ON t.last_edited_by = e.id
      LEFT JOIN users v ON t.verifier_id = v.id
      LEFT JOIN users hl ON t.hiring_lead_id = hl.id
      LEFT JOIN users comp ON t.completed_by = comp.id
      LEFT JOIN users hsu ON t.hiring_stage_updated_by = hsu.id
      LEFT JOIN projects p ON t.project_id = p.id
      WHERE 1=1
    `;
    const params = [];
    let paramIdx = 1;

    if (req.query.assignee_id) {
      sql += ` AND (
        t.assignee_id = $${paramIdx} 
        OR t.creator_id = $${paramIdx} 
        OR t.verifier_id = $${paramIdx} 
        OR t.completed_by = $${paramIdx} 
        OR t.hiring_lead_id = $${paramIdx}
        OR EXISTS (SELECT 1 FROM tasks child WHERE child.parent_id = t.id AND child.assignee_id = $${paramIdx})
      )`;
      params.push(req.query.assignee_id);
      paramIdx++;
    }
    if (req.query.status) {
      sql += ` AND t.status = $${paramIdx++}`;
      params.push(req.query.status);
    }
    if (req.query.category) {
      sql += ` AND LOWER(t.category) = LOWER($${paramIdx++})`;
      params.push(req.query.category);
    }
    if (req.query.pillar) {
      if (req.query.pillar === 'vishwas') {
        sql += ` AND LOWER(t.pillar) = 'vishwas'`;
      } else if (req.query.pillar === 'avishkar') {
        sql += ` AND LOWER(t.pillar) = 'avishkar'`;
      } else if (req.query.pillar === 'nirantar') {
        sql += ` AND LOWER(t.pillar) = 'nirantar'`;
      } else if (req.query.pillar === 'saksham') {
        sql += ` AND LOWER(t.pillar) = 'saksham'`;
      } else if (req.query.pillar === 'upakaram') {
        sql += ` AND LOWER(t.pillar) = 'upakaram'`;
      } else if (req.query.pillar === 'general') {
        sql += ` AND (t.pillar IS NULL OR LOWER(t.pillar) = 'general')`;
      }
    }

    // Upakaram Confidentiality Check (restrict upakaram tasks to admin or authorized users)
    if (req.user.role !== 'admin') {
      const { rows: uRows } = await db.query('SELECT can_access_upakaram FROM users WHERE id = $1', [req.user.id]);
      if (!uRows[0]?.can_access_upakaram) {
        sql += ` AND (LOWER(COALESCE(t.pillar, '')) != 'upakaram' OR t.assignee_id = $${paramIdx} OR t.creator_id = $${paramIdx} OR t.verifier_id = $${paramIdx} OR t.completed_by = $${paramIdx})`;
        params.push(req.user.id);
        paramIdx++;
      }
    }
    if (req.query.priority) {
      sql += ` AND t.priority = $${paramIdx++}`;
      params.push(req.query.priority);
    }
    if (req.query.search) {
      sql += ` AND (t.title LIKE $${paramIdx++} OR t.description LIKE $${paramIdx++})`;
      params.push(`%${req.query.search}%`, `%${req.query.search}%`);
    }
    if (req.query.project_id) {
      sql += ` AND t.project_id = $${paramIdx++}`;
      params.push(req.query.project_id);
    } else if (req.query.general_only === 'true') {
      sql += ` AND t.project_id IS NULL`;
    }

    // Created date range filtering (always IST = Asia/Kolkata; compares ONLY task created_at)
    if (req.query.date_range) {
      const dr = req.query.date_range;
      const istCreatedDate = `((t.created_at AT TIME ZONE CURRENT_SETTING('TimeZone')) AT TIME ZONE 'Asia/Kolkata')::date`;
      const istToday = `(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date`;

      if (dr === 'today') {
        sql += ` AND ${istCreatedDate} = ${istToday}`;
      } else if (dr === 'yesterday') {
        sql += ` AND ${istCreatedDate} = (${istToday} - INTERVAL '1 day')::date`;
      } else if (dr === 'week') {
        sql += ` AND ${istCreatedDate} >= (${istToday} - INTERVAL '6 days')::date AND ${istCreatedDate} <= ${istToday}`;
      } else if (dr === 'month') {
        sql += ` AND DATE_TRUNC('month', ${istCreatedDate}) = DATE_TRUNC('month', ${istToday})`;
      } else if (dr === 'year') {
        sql += ` AND DATE_TRUNC('year', ${istCreatedDate}) = DATE_TRUNC('year', ${istToday})`;
      } else if (dr === 'custom') {
        if (req.query.from) {
          sql += ` AND ${istCreatedDate} >= $${paramIdx++}::date`;
          params.push(req.query.from);
        }
        if (req.query.to) {
          sql += ` AND ${istCreatedDate} <= $${paramIdx++}::date`;
          params.push(req.query.to);
        }
      }
    }

    // Deduplicate group task copies across all views (always return root tasks only)
    sql += ' AND (t.parent_id IS NULL OR t.id = t.parent_id)';

    // Role-specific task visibility restrictions:
    if (req.user.role === 'intern') {
      // Interns see only their own tasks + tasks assigned to them to verify or completed by them
      sql += ` AND (t.assignee_id = $${paramIdx} OR t.creator_id = $${paramIdx} OR t.verifier_id = $${paramIdx} OR t.completed_by = $${paramIdx})`;
      params.push(req.user.id);
      paramIdx++;
    } else if (req.user.role !== 'admin' && req.user.role !== 'manager') {
      // Regular employees see tasks where they are primary assignee, creator, verifier, completer, or assigned in a group task copy
      if (req.query.assignee_id) {
        sql += ` AND (t.assignee_id = $${paramIdx} OR EXISTS (SELECT 1 FROM tasks child WHERE child.parent_id = t.id AND child.assignee_id = $${paramIdx}))`;
        params.push(req.query.assignee_id);
        paramIdx++;
      } else if (!req.query.project_id) {
        sql += ` AND (
          t.assignee_id = $${paramIdx} 
          OR t.creator_id = $${paramIdx} 
          OR t.verifier_id = $${paramIdx} 
          OR t.completed_by = $${paramIdx}
          OR EXISTS (SELECT 1 FROM users u WHERE u.id = t.assignee_id AND u.mentor_id = $${paramIdx})
          OR EXISTS (SELECT 1 FROM tasks child WHERE child.parent_id = t.id AND child.assignee_id = $${paramIdx})
        )`;
        params.push(req.user.id);
        paramIdx++;
      }
    }

    sql += ' ORDER BY t.created_at DESC';

    const { rows: tasks } = await db.query(sql, params);
    for (const task of tasks) {
      await enrichTask(task);
    }
    res.json(tasks);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/tasks/:id', auth, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT t.*, 
        u.name as assignee_name, u.email as assignee_email, u.mentor_id as assignee_mentor_id, u.role as assignee_role,
        m.name as mentor_name,
        c.name as creator_name, c.role as creator_role, c.department as creator_department, 
        e.name as last_edited_by_name,
        v.name as verifier_name, v.role as verifier_role, v.department as verifier_department,
        hl.name as hiring_lead_name, hl.role as hiring_lead_role,
        comp.name as completer_name,
        hsu.name as hiring_stage_updater_name,
        p.name as project_name
      FROM tasks t
      LEFT JOIN users u ON t.assignee_id = u.id
      LEFT JOIN users m ON u.mentor_id = m.id
      LEFT JOIN users c ON t.creator_id = c.id
      LEFT JOIN users e ON t.last_edited_by = e.id
      LEFT JOIN users v ON t.verifier_id = v.id
      LEFT JOIN users hl ON t.hiring_lead_id = hl.id
      LEFT JOIN users comp ON t.completed_by = comp.id
      LEFT JOIN users hsu ON t.hiring_stage_updated_by = hsu.id
      LEFT JOIN projects p ON t.project_id = p.id
      WHERE t.id = $1
    `, [req.params.id]);
    const task = rows[0];
    if (!task) return res.status(404).json({ error: 'Task not found' });

    if (req.user.role === 'intern') {
      if (task.assignee_id !== req.user.id && task.creator_id !== req.user.id && task.verifier_id !== req.user.id) {
        return res.status(403).json({ error: 'Access denied: Interns can only view their own tasks' });
      }
    }

    await enrichTask(task);
    res.json(task);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/tasks', auth, async (req, res) => {
  try {
    const { title, description, color, status, priority, category, pillar, product_line, product_line_other, duration_type, is_red_flagged, red_flag_reason, assignee_id, assignee_ids,
      start_date, due_date, estimated_hours, project_id, verifier_id,
      vacancies_count, hiring_stage, hr_strategy_notes,
      hiring_department, hiring_lead_id, way_of_hiring,
      training_module, training_level, training_video_url, training_doc_url } = req.body;

    const cleanTitle = (title || '').trim();
    if (!cleanTitle) return res.status(400).json({ error: 'Title required' });

    const { rows: existingDuplicate } = await db.query(
      'SELECT id, title FROM tasks WHERE LOWER(TRIM(title)) = LOWER($1) LIMIT 1',
      [cleanTitle]
    );
    if (existingDuplicate.length > 0) {
      return res.status(400).json({
        error: `A task with the title "${existingDuplicate[0].title}" already exists. Task titles must be unique.`
      });
    }

    if (req.user.role === 'intern') {
      return res.status(403).json({ 
        error: 'Interns cannot create tasks. Tasks must be assigned by a mentor or manager.' 
      });
    }

    const isManagerOrAdmin = ['admin', 'manager', 'site_manager', 'sales_manager'].includes(req.user.role);

    const targetAssigneeIds = (assignee_ids && Array.isArray(assignee_ids) && assignee_ids.length > 0)
      ? assignee_ids.map(Number)
      : [assignee_id ? Number(assignee_id) : Number(req.user.id)];

    let isAuthorizedMentor = true;
    for (const tId of targetAssigneeIds) {
      if (tId !== req.user.id) {
        const { rows: menteeRows } = await db.query(
          "SELECT id FROM users WHERE id = $1 AND (mentor_id = $2 OR role = 'intern')",
          [tId, req.user.id]
        );
        if (!menteeRows[0]) {
          isAuthorizedMentor = false;
          break;
        }
      }
    }

    const isAssigningToOthers = targetAssigneeIds.some(id => id !== req.user.id);

    if (!isManagerOrAdmin && (!isAssigningToOthers || !isAuthorizedMentor)) {
      const { rows: weekRows } = await db.query(`
        SELECT COUNT(*) as count FROM tasks 
        WHERE creator_id = $1 AND assignee_id = $1 AND created_at >= DATE_TRUNC('week', CURRENT_TIMESTAMP)
      `, [req.user.id]);
      const weekCount = parseInt(weekRows[0]?.count || '0', 10);
      if (weekCount >= 2) {
        return res.status(403).json({ 
          error: 'Weekly task creation limit reached (max 2 self-created tasks per week). Please ask your Manager or Admin to assign tasks.' 
        });
      }

      const { rows: monthRows } = await db.query(`
        SELECT COUNT(*) as count FROM tasks 
        WHERE creator_id = $1 AND assignee_id = $1 AND created_at >= DATE_TRUNC('month', CURRENT_TIMESTAMP)
      `, [req.user.id]);
      const monthCount = parseInt(monthRows[0]?.count || '0', 10);
      if (monthCount >= 10) {
        return res.status(403).json({ 
          error: 'Monthly task creation limit reached (max 10 self-created tasks per month). Please ask your Manager or Admin to assign tasks.' 
        });
      }
    }

    let assignees = [];
    if (!isManagerOrAdmin && !isAuthorizedMentor) {
      assignees = [req.user.id];
    } else if (assignee_ids && Array.isArray(assignee_ids) && assignee_ids.length > 0) {
      assignees = assignee_ids;
    } else {
      assignees = [assignee_id || req.user.id];
    }

    if (assignees.some(aid => inactiveUserIds.has(Number(aid)))) {
      return res.status(400).json({ error: 'Cannot assign a new task to an employee who has left the company.' });
    }

    const createdTasks = [];

    let parentId = null;
    const insertedIds = [];
    for (let i = 0; i < assignees.length; i++) {
      const targetId = assignees[i];
      const result = await db.query(`
        INSERT INTO tasks (title, description, color, status, priority, category, pillar, product_line, product_line_other, duration_type, is_red_flagged, red_flag_reason,
          assignee_id, creator_id, start_date, due_date, estimated_hours, parent_id, project_id, verifier_id,
          vacancies_count, hiring_stage, hr_strategy_notes, hiring_department, hiring_lead_id, way_of_hiring,
          training_module, training_level, training_video_url, training_doc_url)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30) RETURNING id
      `, [
        title, description || '', color || 'slate', status || 'todo',
        priority || 'medium', category || 'General', pillar || 'general',
        product_line || 'general', product_line_other || '',
        duration_type || 'exact',
        Boolean(is_red_flagged), red_flag_reason || '',
        targetId, req.user.id,
        start_date || null, due_date || null, estimated_hours || 0,
        i === 0 ? null : parentId,
        project_id || null,
        verifier_id || null,
        Number(vacancies_count || 0),
        hiring_stage || '',
        hr_strategy_notes || '',
        hiring_department || '',
        hiring_lead_id ? Number(hiring_lead_id) : null,
        way_of_hiring || '',
        training_module || '',
        training_level || 'Beginner',
        training_video_url || '',
        training_doc_url || ''
      ]);

      const insertedId = result.rows[0].id;
      insertedIds.push(insertedId);
      if (i === 0) {
        parentId = insertedId;
        if (assignees.length > 1) {
          await db.query('UPDATE tasks SET parent_id = $1 WHERE id = $2', [parentId, parentId]);
        }
      }

      if (project_id && targetId) {
        await db.query(`
          INSERT INTO project_members (project_id, user_id)
          VALUES ($1, $2) ON CONFLICT (project_id, user_id) DO NOTHING
        `, [project_id, targetId]);
      }
    }

    for (const insertedId of insertedIds) {
      const { rows } = await db.query(`
        SELECT t.*, u.name as assignee_name, c.name as creator_name, c.role as creator_role, c.department as creator_department, 
          e.name as last_edited_by_name,
          v.name as verifier_name, v.role as verifier_role, v.department as verifier_department,
          comp.name as completer_name
        FROM tasks t
        LEFT JOIN users u ON t.assignee_id = u.id
        LEFT JOIN users c ON t.creator_id = c.id
        LEFT JOIN users e ON t.last_edited_by = e.id
        LEFT JOIN users v ON t.verifier_id = v.id
        LEFT JOIN users comp ON t.completed_by = comp.id
        WHERE t.id = $1
      `, [insertedId]);
      const task = rows[0];
      await enrichTask(task);
      createdTasks.push(task);

      let msg = '';
      if (task.creator_id === task.assignee_id) {
        msg = `${req.user.name} self-assigned task: "${title}"`;
      } else if (task.assignee_name) {
        msg = `${req.user.name} assigned task: "${title}" to ${task.assignee_name}`;
      } else {
        msg = `${req.user.name} created task: "${title}"`;
      }
      await notifyRelevantUsers(req.user.id, msg, task.id, [], task.verifier_id ? [task.verifier_id] : []);

      if (task.verifier_id && Number(task.verifier_id) !== Number(req.user.id)) {
        await createNotification(task.verifier_id, req.user.id, `${req.user.name} assigned you to verify task: "${title}"`, task.id);
      }
    }

    res.status(201).json(createdTasks.length === 1 ? createdTasks[0] : { tasks: createdTasks });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/tasks/bulk', auth, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only admins can perform bulk imports.' });
    }

    const { tasks } = req.body;
    if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
      return res.status(400).json({ error: 'Tasks array is required' });
    }

    const createdTasks = [];

    const client = await db.getClient();
    try {
      await client.query('BEGIN');
      for (const t of tasks) {
        const { title, description, priority, category, pillar, assignee_id } = t;
        const cleanTitle = (title || '').trim();
        if (cleanTitle) {
          const { rows: existingDuplicate } = await client.query(
            'SELECT id, title FROM tasks WHERE LOWER(TRIM(title)) = LOWER($1) LIMIT 1',
            [cleanTitle]
          );
          if (existingDuplicate.length > 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              error: `Bulk import cancelled: A task with title "${existingDuplicate[0].title}" already exists.`
            });
          }
        }
        const result = await client.query(`
          INSERT INTO tasks (title, description, color, status, priority, category, pillar,
            assignee_id, creator_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id
        `, [
          title,
          description || '',
          'slate', // default color
          'todo',  // default status
          priority || 'medium',
          category || 'General',
          pillar || 'general',
          assignee_id || null,
          req.user.id
        ]);
        
        const insertedId = result.rows[0].id;
        const { rows } = await client.query(`
          SELECT t.*, u.name as assignee_name, c.name as creator_name, c.role as creator_role, c.department as creator_department, e.name as last_edited_by_name
          FROM tasks t
          LEFT JOIN users u ON t.assignee_id = u.id
          LEFT JOIN users c ON t.creator_id = c.id
          LEFT JOIN users e ON t.last_edited_by = e.id
          WHERE t.id = $1
        `, [insertedId]);
        const task = rows[0];
        // Note: enrichTask uses db.query, which operates outside this client's transaction.
        // It's safe since enrichTask only reads data that's already committed or isn't part of this insert (parent group tasks)
        // But for consistency within transaction we skip enrichTask for now and do it after commit, or let the caller deal with it.
        // Wait, enrichTask looks up group assignees. We can run it after commit.
        createdTasks.push(task);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    
    // Enrich and notify after transaction
    for (const task of createdTasks) {
      await enrichTask(task);
      if (task.assignee_id) {
        const msg = `${req.user.name} assigned task: "${task.title}" to ${task.assignee_name}`;
        await notifyRelevantUsers(req.user.id, msg, task.id);
      }
    }

    res.status(201).json(createdTasks);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to complete bulk import.' });
  }
});

router.put('/tasks/:id', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: currentTaskRows } = await db.query('SELECT * FROM tasks WHERE id = $1', [id]);
    const currentTask = currentTaskRows[0];
    if (!currentTask) return res.status(404).json({ error: 'Task not found' });

    // Authorization check for non-admin/non-manager roles (employee, intern, site_manager, etc.)
    if (!['admin', 'manager'].includes(req.user.role)) {
      const uId = Number(req.user.id);
      const isAssignee = Number(currentTask.assignee_id) === uId;
      const isCreator = Number(currentTask.creator_id) === uId;
      const isVerifier = Number(currentTask.verifier_id) === uId;
      const isCompleter = Number(currentTask.completed_by) === uId;
      const isHiringLead = Number(currentTask.hiring_lead_id) === uId;
      let groupAssigneeIds = [];
      try {
        groupAssigneeIds = typeof currentTask.group_assignee_ids === 'string' 
          ? JSON.parse(currentTask.group_assignee_ids) 
          : (currentTask.group_assignee_ids || []);
      } catch {}
      const isGroupAssignee = Array.isArray(groupAssigneeIds) && groupAssigneeIds.map(Number).includes(uId);

      if (!isAssignee && !isCreator && !isVerifier && !isCompleter && !isHiringLead && !isGroupAssignee) {
        return res.status(403).json({ error: 'Not authorized: You can only update tasks assigned to you or created by you.' });
      }

      if (req.user.role === 'intern') {
        const allowedForIntern = ['status', 'progress_percent', 'logical_explanation', 'stage_verification', 'move_back_reason', 'from_stage_label', 'to_stage_label'];
        const attemptedFields = Object.keys(req.body);
        const hasDisallowed = attemptedFields.some(f => !allowedForIntern.includes(f));
        if (hasDisallowed) {
          return res.status(403).json({ 
            error: 'Interns can only update task status, progress, explanations, and stage plans. Task definition cannot be edited by interns.' 
          });
        }
      }
    }

    const { rows: creatorRows } = await db.query('SELECT role, department FROM users WHERE id = $1', [currentTask.creator_id]);
    const creator = creatorRows[0];
    const creatorRole = creator ? creator.role : 'admin';
    const creatorDept = creator ? creator.department : 'Engineering';

    if (req.user.role === 'manager') {
      const isSelf = currentTask.creator_id === req.user.id;
      const isSameDeptEmployee = creatorRole === 'employee' && creatorDept === req.user.department;
      if (!isSelf && !isSameDeptEmployee) {
        const allowedFieldsForRestricted = ['status', 'priority', 'progress_percent', 'logical_explanation', 'stage_verification', 'verifier_verified_at', 'verifier_comment', 'admin_redo_stage', 'move_back_reason', 'from_stage_label', 'to_stage_label'];
        const attemptedFields = Object.keys(req.body);
        const hasDisallowed = attemptedFields.some(f => !allowedFieldsForRestricted.includes(f));
        if (hasDisallowed) {
          return res.status(403).json({ error: 'Managers are only authorized to change status, priority, progress, and explanation for this task.' });
        }
      }
    }

    // ── MOVE TASK BACKWARD WITH REASON ──
    if (req.body.move_back_reason) {
      const moveReason = (req.body.move_back_reason || '').trim();
      if (!moveReason) {
        return res.status(400).json({ error: 'A reason must be provided when moving a task back to a previous stage.' });
      }

      const targetStage = req.body.status;
      if (!targetStage) {
        return res.status(400).json({ error: 'Target stage is required when moving back.' });
      }

      const fromStage = currentTask.status;
      const fromStageLabel = req.body.from_stage_label || fromStage;
      const toStageLabel = req.body.to_stage_label || targetStage;

      // Reset verification and completion flags
      req.body.verifier_verified_at = null;
      req.body.verifier_comment = null;
      req.body.verified_at = null;
      req.body.completed_by = null;

      // Parse and update stage_verifications history
      let existingVerifications = [];
      try {
        existingVerifications = typeof currentTask.stage_verifications === 'string'
          ? JSON.parse(currentTask.stage_verifications) : (currentTask.stage_verifications || []);
      } catch (e) { existingVerifications = []; }
      if (!Array.isArray(existingVerifications)) existingVerifications = [];

      const moveBackRecord = {
        id: Date.now(),
        type: 'stage_move_back',
        from_stage: fromStage,
        to_stage: targetStage,
        from_stage_label: fromStageLabel,
        to_stage_label: toStageLabel,
        reason: moveReason,
        moved_by_id: req.user.id,
        moved_by_name: req.user.name,
        moved_by_role: req.user.role,
        timestamp: new Date().toISOString()
      };
      existingVerifications.push(moveBackRecord);
      req.body.stage_verifications = JSON.stringify(existingVerifications);

      // Insert comment into admin_comments table
      try {
        await db.query(
          'INSERT INTO admin_comments (task_id, admin_id, comment_text) VALUES ($1, $2, $3)',
          [id, req.user.id, `↩️ Moved back from ${fromStageLabel} to ${toStageLabel} by ${req.user.name}:\n${moveReason}`]
        );
      } catch (err) {
        console.error('Failed to log move back comment:', err.message);
      }

      // Notify all relevant users (all Admins, assignee, verifier, creator) of the task move back
      try {
        const moveBackMsg = `↩️ ${req.user.name} moved task "${currentTask.title}" back to ${toStageLabel}: "${moveReason}"`;
        await notifyRelevantUsers(req.user.id, moveBackMsg, id);
      } catch (err) {
        console.error('Failed to notify users of task move back:', err.message);
      }
    } else if (req.body.admin_redo_stage) {
      // Legacy admin redo fallback
      const redo = req.body.admin_redo_stage;
      const targetStage = redo.target_stage;
      const targetStageLabel = redo.target_stage_label || targetStage;
      const redoReason = (redo.reason || '').trim();

      if (!targetStage) {
        return res.status(400).json({ error: 'Target stage is required for stage redo.' });
      }
      if (!redoReason) {
        return res.status(400).json({ error: 'A reason must be provided for returning the task to redo.' });
      }

      req.body.status = targetStage;
      req.body.verifier_verified_at = null;
      req.body.verifier_comment = null;
      req.body.verified_at = null;
      req.body.completed_by = null;

      let existingVerifications = [];
      try {
        existingVerifications = typeof currentTask.stage_verifications === 'string'
          ? JSON.parse(currentTask.stage_verifications) : (currentTask.stage_verifications || []);
      } catch (e) { existingVerifications = []; }
      if (!Array.isArray(existingVerifications)) existingVerifications = [];

      const redoRecord = {
        id: Date.now(),
        type: 'stage_move_back',
        from_stage: currentTask.status,
        to_stage: targetStage,
        from_stage_label: currentTask.status,
        to_stage_label: targetStageLabel,
        reason: redoReason,
        moved_by_id: req.user.id,
        moved_by_name: req.user.name,
        moved_by_role: req.user.role,
        timestamp: new Date().toISOString()
      };
      existingVerifications.push(redoRecord);
      req.body.stage_verifications = JSON.stringify(existingVerifications);

      try {
        await db.query(
          'INSERT INTO admin_comments (task_id, admin_id, comment_text) VALUES ($1, $2, $3)',
          [id, req.user.id, `↩️ Moved back from ${currentTask.status} to ${targetStageLabel} by ${req.user.name}:\n${redoReason}`]
        );
      } catch (err) {
        console.error('Failed to log admin redo comment:', err.message);
      }

      try {
        const redoNotif = `↩️ ${req.user.name} moved task "${currentTask.title}" back to ${targetStageLabel}: "${redoReason}"`;
        await notifyRelevantUsers(req.user.id, redoNotif, id);
      } catch (err) {
        console.error('Failed to notify users of admin redo:', err.message);
      }
    }

    let verificationRequired = false;
    const isVerifierOrAdmin = req.user.role === 'admin' || (currentTask.verifier_id && Number(currentTask.verifier_id) === Number(req.user.id));

    const verifierChanged = req.body.verifier_id !== undefined && 
      (req.body.verifier_id ? Number(req.body.verifier_id) !== Number(currentTask.verifier_id) : currentTask.verifier_id !== null);

    // Only treat status='completed' as a NEW completion attempt if the task wasn't already completed
    const isNewCompletionAttempt = req.body.status === 'completed' && currentTask.status !== 'completed';

    if (verifierChanged && req.body.verifier_id && (currentTask.status === 'completed' || currentTask.completed_by)) {
      // Reassigning verifier on a completed/verified task -> sets status to under_review for new verifier
      req.body.status = 'under_review';
      req.body.completed_by = currentTask.completed_by || currentTask.verifier_id || (currentTask.status === 'completed' ? 1 : null);
      req.body.verified_at = null;
      req.body.verifier_verified_at = null;
      req.body.verifier_comment = null;
      verificationRequired = true;
    } else if (isNewCompletionAttempt) {
      // Task is being marked completed for the first time
      const targetVerifierId = currentTask.verifier_id ? Number(currentTask.verifier_id) : null;
      const isCallerAssignedVerifier = Boolean(targetVerifierId && targetVerifierId === Number(req.user.id));
      const isCallerAdmin = req.user.role === 'admin';
      let isTargetVerifierAdmin = false;
      if (targetVerifierId) {
        const { rows: vUserRows } = await db.query('SELECT role, name FROM users WHERE id = $1', [targetVerifierId]);
        isTargetVerifierAdmin = vUserRows[0]?.role === 'admin';
      }

      if (!targetVerifierId || targetVerifierId === 1 || isTargetVerifierAdmin) {
        // No specific non-admin verifier assigned: Admin verifies directly
        if (!isCallerAdmin && !isCallerAssignedVerifier) {
          return res.status(403).json({ error: 'Only an Admin or the assigned verifier can complete this task.' });
        }
        req.body.verified_at = new Date();
        req.body.completed_by = req.user.id;
      } else {
        // Task HAS a specific assigned verifier who is not Admin (e.g. Suraj)
        if (isCallerAssignedVerifier && !isCallerAdmin) {
          // The assigned verifier is signing off!
          // Step 1: Record verifier sign-off, but keep task in under_review pending Admin final sign-off
          req.body.verifier_verified_at = new Date();
          req.body.verifier_comment = (req.body.verification_comment || 'Deliverables verified and approved for Admin final sign-off').trim();
          req.body.status = currentTask.status; // Keep in current review status
          delete req.body.completed_by;
          delete req.body.verified_at;

          let existingVerifications = [];
          try {
            existingVerifications = typeof currentTask.stage_verifications === 'string'
              ? JSON.parse(currentTask.stage_verifications) : (currentTask.stage_verifications || []);
          } catch (e) { existingVerifications = []; }
          if (!Array.isArray(existingVerifications)) existingVerifications = [];

          existingVerifications.push({
            id: Date.now(),
            type: 'verifier_final_approval',
            verified_by_id: req.user.id,
            verified_by_name: req.user.name,
            verified_by_role: req.user.role,
            comment: req.body.verifier_comment,
            status: 'verifier_approved_pending_admin',
            timestamp: new Date().toISOString()
          });
          req.body.stage_verifications = JSON.stringify(existingVerifications);

          try {
            await db.query(
              'INSERT INTO admin_comments (task_id, admin_id, comment_text) VALUES ($1, $2, $3)',
              [id, req.user.id, `🛡️ Verifier Sign-off by ${req.user.name}:\n${req.body.verifier_comment}`]
            );
            const { rows: leaders } = await db.query("SELECT id FROM users WHERE role IN ('admin', 'manager')");
            for (const leader of leaders) {
              await createNotification(
                leader.id,
                req.user.id,
                `🛡️ ${req.user.name} (Assigned Verifier) verified task "${currentTask.title}". It is awaiting final sign-off to complete.`,
                id
              );
            }
          } catch (err) {
            console.error('Failed to notify admins of verifier sign-off:', err.message);
          }
        } else if (isCallerAdmin) {
          // Admin is attempting final completion
          // Hierarchy rule: Has the assigned verifier verified first?
          if (!currentTask.verifier_verified_at && !req.body.verifier_verified_at) {
            return res.status(403).json({
              error: `Verification Hierarchy Required: This task must first be verified by the assigned verifier (${currentTask.verifier_name || 'Assigned Verifier'}) before Admin final completion.`
            });
          }
          // Assigned verifier already verified: Admin gives final completion sign-off!
          req.body.verified_at = new Date();
          req.body.completed_by = req.user.id;

          let existingVerifications = [];
          try {
            existingVerifications = typeof currentTask.stage_verifications === 'string'
              ? JSON.parse(currentTask.stage_verifications) : (currentTask.stage_verifications || []);
          } catch (e) { existingVerifications = []; }
          if (!Array.isArray(existingVerifications)) existingVerifications = [];

          existingVerifications.push({
            id: Date.now(),
            type: 'admin_final_approval',
            verified_by_id: req.user.id,
            verified_by_name: req.user.name,
            verified_by_role: req.user.role,
            comment: (req.body.verification_comment || 'Admin final verification sign-off completed').trim(),
            status: 'completed',
            timestamp: new Date().toISOString()
          });
          req.body.stage_verifications = JSON.stringify(existingVerifications);

          try {
            await db.query(
              'INSERT INTO admin_comments (task_id, admin_id, comment_text) VALUES ($1, $2, $3)',
              [id, req.user.id, `✅ Admin Final Completion Sign-off:\n${(req.body.verification_comment || 'Admin approved & completed').trim()}`]
            );
          } catch (err) {
            console.error('Failed to insert admin completion comment:', err.message);
          }
        } else {
          return res.status(403).json({ error: 'Only the assigned verifier or an Admin can review this task.' });
        }
      }
    } else if (req.body.status === 'completed' && currentTask.status === 'completed') {
      // Task was already completed and user is just editing other fields
      if (!currentTask.completed_by && req.user?.id) {
        req.body.completed_by = req.user.id;
      }
      delete req.body.status;
    } else if (req.body.status && req.body.status !== 'completed') {
      // Task is being moved back to a non-completed stage: clear previous completion/verification metadata
      req.body.completed_by = null;
      req.body.verified_at = null;
      req.body.verifier_verified_at = null;
      req.body.verifier_comment = null;
    }

    if (req.body.title !== undefined) {
      const cleanTitle = (req.body.title || '').trim();
      if (!cleanTitle) return res.status(400).json({ error: 'Task title cannot be empty.' });

      const currentTitle = (currentTask.title || '').trim().toLowerCase();
      // Only enforce duplicate title check if the title is actually being modified
      if (cleanTitle.toLowerCase() !== currentTitle) {
        const currentParentId = currentTask.parent_id || currentTask.id;
        const { rows: existingDuplicate } = await db.query(
          'SELECT id, title FROM tasks WHERE LOWER(TRIM(title)) = LOWER($1) AND id != $2 AND parent_id IS DISTINCT FROM $3 AND id != $3 LIMIT 1',
          [cleanTitle, id, currentParentId]
        );
        if (existingDuplicate.length > 0) {
          return res.status(400).json({
            error: `A task with the title "${existingDuplicate[0].title}" already exists. Task titles must be unique.`
          });
        }
      }
    }

    if (req.body.hiring_stage !== undefined && req.body.hiring_stage !== currentTask.hiring_stage) {
      req.body.hiring_stage_updated_by = req.user.id;
      req.body.hiring_stage_updated_at = new Date();
    }

    if (req.body.stage_verification) {
      let existingVerifications = [];
      try {
        existingVerifications = typeof currentTask.stage_verifications === 'string'
          ? JSON.parse(currentTask.stage_verifications)
          : (currentTask.stage_verifications || []);
      } catch (e) {
        existingVerifications = [];
      }
      if (!Array.isArray(existingVerifications)) existingVerifications = [];

      const sv = req.body.stage_verification;
      const action = sv.action || 'approve';

      // ── ENFORCE OPTION B: Intermediate Stage Review Authorization ──
      if (['approve', 'reject', 'update_feedback', 'direct_advance'].includes(action)) {
        if (currentTask.assignee_id && Number(currentTask.assignee_id) === Number(req.user.id)) {
          return res.status(403).json({
            error: 'You cannot approve or verify your own stage deliverables. Only the assigned verifier can approve.'
          });
        }
        if (currentTask.verifier_id) {
          if (Number(currentTask.verifier_id) !== Number(req.user.id)) {
            const { rows: vRows } = await db.query('SELECT name FROM users WHERE id = $1', [currentTask.verifier_id]);
            const vName = vRows[0]?.name || 'the assigned verifier';
            return res.status(403).json({
              error: `Only the assigned verifier (${vName}) is authorized to review, approve, or reject this stage. Admin verification occurs at final sign-off.`
            });
          }
        } else {
          // If no verifier is assigned: ONLY Admin is authorized to verify
          if (req.user.role !== 'admin') {
            return res.status(403).json({
              error: 'No verifier is assigned to this task. Only Admin can review, approve, or reject stages until an assigned verifier is designated.'
            });
          }
        }
      }

      // Determine supervising verifier or admin default
      let verifierUserId = currentTask.verifier_id ? Number(currentTask.verifier_id) : null;
      let verifierUserName = null;

      if (verifierUserId) {
        const { rows: vRows } = await db.query('SELECT name FROM users WHERE id = $1', [verifierUserId]);
        verifierUserName = vRows[0]?.name || 'Verifier';
      } else {
        const { rows: aRows } = await db.query("SELECT id, name FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1");
        if (aRows.length > 0) {
          verifierUserId = aRows[0].id;
          verifierUserName = aRows[0].name || 'Admin';
        } else {
          verifierUserName = 'Admin';
        }
      }

      const stageLabel = sv.stage_label || `${sv.from_stage_label || sv.from_stage || 'Current'} ➔ ${sv.to_stage_label || sv.to_stage || 'Next'}`;

      if (action === 'submit_plan') {
        const achievementsText = (sv.achievements || sv.plan_notes || sv.comment || '').trim();
        const proposedTimeText = (sv.proposed_review_time || sv.proposed_time || '').trim();
        const combinedNotes = proposedTimeText
          ? `${achievementsText}\n\n🕒 Proposed Review Time: ${proposedTimeText}`
          : achievementsText;

        const newRecord = {
          id: Date.now(),
          type: 'stage_plan',
          from_stage: sv.from_stage || currentTask.status,
          to_stage: sv.to_stage,
          from_stage_label: sv.from_stage_label || sv.from_stage,
          to_stage_label: sv.to_stage_label || sv.to_stage,
          stage_label: stageLabel,
          plan_section: sv.plan_section || 'General Stage Deliverables',
          achievements: achievementsText,
          proposed_review_time: proposedTimeText,
          plan_notes: combinedNotes,
          submitted_by_id: req.user.id,
          submitted_by_name: req.user.name,
          submitted_by_role: req.user.role,
          verifier_id: verifierUserId,
          verifier_name: verifierUserName,
          status: 'pending_approval',
          timestamp: new Date().toISOString()
        };
        existingVerifications.push(newRecord);
        req.body.stage_verifications = JSON.stringify(existingVerifications);

        // Employee submitting plan: keep task at current stage until verified
        delete req.body.status;

        const commentHeader = sv.is_revision ? 'Stage Plan (Revised)' : 'Stage Review Request';
        try {
          const commentBody = proposedTimeText
            ? `${commentHeader} - ${newRecord.stage_label}:\n🏆 Achievements / Deliverables:\n${achievementsText || 'Completed stage requirements.'}\n\n🕒 Proposed Review Time: ${proposedTimeText}`
            : `${commentHeader} - ${newRecord.stage_label}:\n${achievementsText || 'Completed stage requirements.'}`;
          await db.query(
            'INSERT INTO admin_comments (task_id, admin_id, comment_text) VALUES ($1, $2, $3)',
            [id, req.user.id, commentBody]
          );
        } catch (err) {
          console.error('Failed to insert stage plan comment:', err.message);
        }

        try {
          const timeSnippet = proposedTimeText ? ` (Proposed: ${proposedTimeText})` : '';
          const notifMsg = sv.is_revision
            ? `📝 ${req.user.name} submitted a revised stage plan for "${currentTask.title}" (${newRecord.stage_label}) awaiting verification${timeSnippet}.`
            : `📝 ${req.user.name} requested stage verification for "${currentTask.title}" (${newRecord.stage_label})${timeSnippet}.`;
          await notifyRelevantUsers(req.user.id, notifMsg, id, verifierUserId ? [verifierUserId] : []);
        } catch (err) {
          console.error('Failed to notify users of stage plan submission:', err.message);
        }
      } else if (action === 'reject' || action === 'update_feedback') {
        const isUpdate = action === 'update_feedback';
        const lastPending = [...existingVerifications].reverse().find(v => v.status === 'changes_requested' || v.status === 'pending_approval');
        if (lastPending) {
          lastPending.status = 'changes_requested';
          lastPending.reviewed_by_id = req.user.id;
          lastPending.reviewed_by_name = req.user.name;
          lastPending.review_comment = (sv.comment || '').trim();
          lastPending.reviewed_at = new Date().toISOString();
        } else {
          existingVerifications.push({
            id: Date.now(),
            type: 'stage_rejection',
            stage_label: stageLabel,
            from_stage: sv.from_stage || currentTask.status,
            to_stage: sv.to_stage,
            from_stage_label: sv.from_stage_label || sv.from_stage,
            to_stage_label: sv.to_stage_label || sv.to_stage,
            reviewed_by_id: req.user.id,
            reviewed_by_name: req.user.name,
            review_comment: (sv.comment || '').trim(),
            status: 'changes_requested',
            timestamp: new Date().toISOString()
          });
        }
        req.body.stage_verifications = JSON.stringify(existingVerifications);
        delete req.body.status;

        const commentPrefix = isUpdate ? 'Stage Revision Feedback Updated' : 'Stage Revision Requested';
        try {
          await db.query(
            'INSERT INTO admin_comments (task_id, admin_id, comment_text) VALUES ($1, $2, $3)',
            [id, req.user.id, `${commentPrefix} - ${stageLabel}: ${(sv.comment || '').trim()}`]
          );
        } catch (err) {
          console.error('Failed to insert revision comment:', err.message);
        }

        try {
          const notifMsg = isUpdate
            ? `ℹ️ ${req.user.name} updated the review feedback for "${currentTask.title}": "${(sv.comment || '').trim()}".`
            : `⚠️ ${req.user.name} requested changes on stage plan for "${currentTask.title}": "${(sv.comment || '').trim()}".`;
          await notifyRelevantUsers(req.user.id, notifMsg, id, currentTask.verifier_id ? [currentTask.verifier_id] : []);
        } catch (err) {
          console.error('Failed to notify users of stage revision:', err.message);
        }
      } else {
        // Approve / Direct Advance
        const lastPending = [...existingVerifications].reverse().find(v => v.status === 'pending_approval' || v.status === 'changes_requested');
        if (lastPending) {
          lastPending.status = 'approved';
          lastPending.reviewed_by_id = req.user.id;
          lastPending.reviewed_by_name = req.user.name;
          lastPending.review_comment = (sv.comment || '').trim();
          lastPending.reviewed_at = new Date().toISOString();
        }

        const newVerification = {
          id: Date.now(),
          type: 'stage_approval',
          from_stage: sv.from_stage || currentTask.status,
          to_stage: sv.to_stage || req.body.status || currentTask.status,
          stage_label: stageLabel,
          verified_by_id: req.user.id,
          verified_by_name: req.user.name,
          verified_by_role: req.user.role,
          comment: (sv.comment || 'Stage plan approved & verified').trim(),
          status: 'approved',
          timestamp: new Date().toISOString()
        };
        existingVerifications.push(newVerification);
        req.body.stage_verifications = JSON.stringify(existingVerifications);

        if (sv.to_stage) {
          req.body.status = sv.to_stage;
        }

        try {
          await db.query(
            'INSERT INTO admin_comments (task_id, admin_id, comment_text) VALUES ($1, $2, $3)',
            [id, req.user.id, `Stage Approved - ${newVerification.stage_label}: ${newVerification.comment}`]
          );
        } catch (err) {
          console.error('Failed to insert stage verification comment:', err.message);
        }

        try {
          const notifMsg = `✅ ${req.user.name} approved stage plan for "${currentTask.title}". Task advanced to ${sv.to_stage_label || sv.to_stage}.`;
          await notifyRelevantUsers(req.user.id, notifMsg, id, currentTask.verifier_id ? [currentTask.verifier_id] : []);
        } catch (err) {
          console.error('Failed to notify users of stage approval:', err.message);
        }
      }
    }

    const fields = ['title', 'description', 'color', 'status', 'priority', 'category', 'pillar', 'product_line', 'product_line_other', 'duration_type',
      'is_red_flagged', 'red_flag_reason',
      'progress_percent', 'start_date', 'due_date', 'estimated_hours',
      'logical_explanation', 'project_id', 'verifier_id', 'verifier_verified_at', 'verifier_comment', 'verified_at', 'completed_by', 'stage_verifications',
      'vacancies_count', 'hiring_stage', 'hiring_stage_updated_by', 'hiring_stage_updated_at', 'hr_strategy_notes',
      'hiring_department', 'hiring_lead_id', 'way_of_hiring',
      'training_module', 'training_level', 'training_video_url', 'training_doc_url'];

    const updates = [];
    const values = [];
    let paramIdx = 1;

    for (const field of fields) {
      if (req.body[field] !== undefined) {
        updates.push(`${field} = $${paramIdx++}`);
        values.push(req.body[field]);
      }
    }


    const assignee_id = req.body.assignee_id;
    const assignee_ids = req.body.assignee_ids;

    let desiredAssigneeIds = null;
    if (assignee_ids && Array.isArray(assignee_ids)) {
      desiredAssigneeIds = [...new Set(assignee_ids.map(Number).filter(Boolean))];
    } else if (req.body.assignee_id !== undefined) {
      desiredAssigneeIds = req.body.assignee_id ? [Number(req.body.assignee_id)] : [];
    }

    let currentParentId = currentTask.parent_id || currentTask.id;
    const targetId = Number(id);

    // Fetch existing tasks in this group
    const { rows: groupTasks } = await db.query(
      'SELECT id, assignee_id, parent_id FROM tasks WHERE id = $1 OR parent_id = $1',
      [currentParentId]
    );

    const primaryUpdates = [...updates];
    const primaryValues = [...values];

    if (desiredAssigneeIds !== null) {
      const remainingDesired = new Set(desiredAssigneeIds);
      const targetRow = groupTasks.find(t => t.id === targetId);

      // 1. Manage target task row's assignee
      if (targetRow && targetRow.assignee_id && remainingDesired.has(Number(targetRow.assignee_id))) {
        // Current assignee of target row is still selected by user — keep as is
        remainingDesired.delete(Number(targetRow.assignee_id));
      } else if (remainingDesired.size > 0) {
        // Reassign target row to the first remaining selected assignee
        const firstAssignee = Array.from(remainingDesired)[0];
        primaryUpdates.push(`assignee_id = $${paramIdx++}`);
        primaryValues.push(firstAssignee);
        remainingDesired.delete(firstAssignee);
      } else {
        primaryUpdates.push(`assignee_id = $${paramIdx++}`);
        primaryValues.push(null);
      }

      // 2. Delete tasks for assignees who were un-selected / removed by the user
      const otherRows = groupTasks.filter(t => t.id !== targetId);
      for (const row of otherRows) {
        const rowAssignee = Number(row.assignee_id);
        if (rowAssignee && remainingDesired.has(rowAssignee)) {
          remainingDesired.delete(rowAssignee);
        } else {
          // Assignee removed by user — delete child task clone
          await db.query('DELETE FROM tasks WHERE id = $1', [row.id]);
        }
      }

      // 3. Create task clones for any new assignees added
      if (remainingDesired.size > 0) {
        const { rows: templateRows } = await db.query('SELECT * FROM tasks WHERE id = $1', [targetId]);
        const templateTask = templateRows[0] || currentTask;

        for (const newAssigneeId of remainingDesired) {
          await db.query(`
            INSERT INTO tasks (title, description, color, status, priority, category, pillar,
              assignee_id, creator_id, start_date, due_date, estimated_hours, parent_id, project_id, verifier_id,
              vacancies_count, hiring_stage, hr_strategy_notes, hiring_department, hiring_lead_id, way_of_hiring,
              training_module, training_level, training_video_url, training_doc_url)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
          `, [
            templateTask.title,
            templateTask.description || '',
            templateTask.color || 'slate',
            templateTask.status || 'todo',
            templateTask.priority || 'medium',
            templateTask.category || 'General',
            templateTask.pillar || 'general',
            newAssigneeId,
            templateTask.creator_id,
            templateTask.start_date || null,
            templateTask.due_date || null,
            templateTask.estimated_hours || 0,
            currentParentId,
            templateTask.project_id || null,
            templateTask.verifier_id || null,
            templateTask.vacancies_count || 0,
            templateTask.hiring_stage || 'Requisition Opened',
            templateTask.hr_strategy_notes || '',
            templateTask.hiring_department || null,
            templateTask.hiring_lead_id || null,
            templateTask.way_of_hiring || null,
            templateTask.training_module || '',
            templateTask.training_level || 'Beginner',
            templateTask.training_video_url || '',
            templateTask.training_doc_url || ''
          ]);
        }
      }

      // Update parent_id references appropriately across remaining group tasks
      const { rows: finalGroupTasks } = await db.query(
        'SELECT id FROM tasks WHERE id = $1 OR parent_id = $1',
        [currentParentId]
      );
      if (finalGroupTasks.length > 1) {
        await db.query('UPDATE tasks SET parent_id = $1 WHERE (id = $1 OR parent_id = $1) AND (parent_id IS NULL OR parent_id != $1)', [currentParentId]);
      } else if (finalGroupTasks.length === 1) {
        await db.query('UPDATE tasks SET parent_id = NULL WHERE id = $1 OR parent_id = $1', [currentParentId]);
      }
    }

    if (primaryUpdates.length === 0) return res.status(400).json({ error: 'No fields to update' });

    primaryUpdates.push("updated_at = CURRENT_TIMESTAMP");
    primaryUpdates.push(`last_edited_by = $${paramIdx++}`);
    primaryValues.push(req.user.id);

    // Update target task row
    await db.query(`UPDATE tasks SET ${primaryUpdates.join(', ')} WHERE id = $${paramIdx}`, [...primaryValues, id]);

    // Synchronize common fields (pillar, status, title, description, priority, category, etc.) to all other tasks in the group
    const commonFieldList = ['title', 'description', 'color', 'status', 'priority', 'category', 'pillar',
      'progress_percent', 'start_date', 'due_date', 'estimated_hours',
      'logical_explanation', 'project_id', 'verifier_id', 'verified_at', 'completed_by',
      'vacancies_count', 'hiring_stage', 'hiring_stage_updated_by', 'hiring_stage_updated_at', 'hr_strategy_notes',
      'hiring_department', 'hiring_lead_id', 'way_of_hiring',
      'training_module', 'training_level', 'training_video_url', 'training_doc_url'];

    const commonUpdates = [];
    const commonValues = [];
    let commonParamIdx = 1;

    for (const field of commonFieldList) {
      if (req.body[field] !== undefined) {
        commonUpdates.push(`${field} = $${commonParamIdx++}`);
        commonValues.push(req.body[field]);
      }
    }

    if (commonUpdates.length > 0 && groupTasks.length > 1) {
      commonUpdates.push("updated_at = CURRENT_TIMESTAMP");
      commonUpdates.push(`last_edited_by = $${commonParamIdx++}`);
      commonValues.push(req.user.id);

      await db.query(
        `UPDATE tasks SET ${commonUpdates.join(', ')} WHERE (id = $${commonParamIdx} OR parent_id = $${commonParamIdx}) AND id != $${commonParamIdx + 1}`,
        [...commonValues, currentParentId, id]
      );
    }

    const { rows: updatedRows } = await db.query(`
      SELECT t.*, u.name as assignee_name, u.email as assignee_email,
        c.name as creator_name, c.role as creator_role, c.department as creator_department, 
        e.name as last_edited_by_name,
        v.name as verifier_name, v.role as verifier_role, v.department as verifier_department,
        comp.name as completer_name,
        hsu.name as hiring_stage_updater_name
      FROM tasks t
      LEFT JOIN users u ON t.assignee_id = u.id
      LEFT JOIN users c ON t.creator_id = c.id
      LEFT JOIN users e ON t.last_edited_by = e.id
      LEFT JOIN users v ON t.verifier_id = v.id
      LEFT JOIN users comp ON t.completed_by = comp.id
      LEFT JOIN users hsu ON t.hiring_stage_updated_by = hsu.id
      WHERE t.id = $1
    `, [id]);
    
    const updated = updatedRows[0];
    if (!updated) {
      return res.status(404).json({ error: 'Task not found' });
    }

    let msg = '';
    if (updated.creator_id === updated.assignee_id) {
      msg = `${req.user.name} updated self-assigned task: "${updated.title}"`;
    } else if (updated.assignee_name) {
      msg = `${req.user.name} updated task: "${updated.title}" (assigned to ${updated.assignee_name})`;
    } else {
      msg = `${req.user.name} updated task: "${updated.title}"`;
    }
    await enrichTask(updated);
    updated.verificationRequired = verificationRequired;

    const verificationComment = (req.body.verification_comment || req.body.comment_text || '').trim();
    if (verificationComment && updated.status === 'completed') {
      await db.query(
        'INSERT INTO admin_comments (task_id, admin_id, comment_text) VALUES ($1, $2, $3)',
        [id, req.user.id, `Verification Review: ${verificationComment}`]
      );
    }

    const isStageVerificationAction = Boolean(req.body.stage_verification || req.body.move_back_reason || req.body.admin_redo_stage);
    if (!isStageVerificationAction) {
      if (updated.status === 'completed' && isVerifierOrAdmin) {
        const notifMsg = verificationComment 
          ? `${req.user.name} verified & completed task "${updated.title}" with review: "${verificationComment.substring(0, 50)}${verificationComment.length > 50 ? '...' : ''}"`
          : `${req.user.name} verified and approved task: "${updated.title}" as completed!`;
        await notifyRelevantUsers(req.user.id, notifMsg, updated.id);
      } else if (verificationRequired && updated.verifier_id) {
        await notifyRelevantUsers(req.user.id, `${req.user.name} submitted task "${updated.title}" for verification & review`, updated.id);
      } else {
        await notifyRelevantUsers(req.user.id, msg, updated.id);
      }
    }

    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/tasks/:id', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await db.query('SELECT * FROM tasks WHERE id = $1', [id]);
    const task = rows[0];
    if (!task) return res.status(404).json({ error: 'Task not found' });

    if (task.status === 'completed' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only admins can delete completed tasks' });
    }

    if (req.user.role === 'intern') {
      return res.status(403).json({ error: 'Interns are not authorized to delete tasks' });
    }

    if (req.user.role === 'employee' && task.creator_id !== req.user.id) {
      return res.status(403).json({ error: 'Not authorized to delete this task' });
    }

    const { rows: creatorRows } = await db.query('SELECT role, department FROM users WHERE id = $1', [task.creator_id]);
    const creator = creatorRows[0];
    const creatorRole = creator ? creator.role : 'admin';
    const creatorDept = creator ? creator.department : 'Engineering';

    if (req.user.role === 'manager') {
      const isSelf = task.creator_id === req.user.id;
      const isSameDeptEmployee = creatorRole === 'employee' && creatorDept === req.user.department;
      if (!isSelf && !isSameDeptEmployee) {
        return res.status(403).json({ error: 'Not authorized to delete tasks created by admins or employees in other departments' });
      }
    }

    await db.query('DELETE FROM tasks WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── COMMENTS ───────────────────────────────────────────────────
router.post('/tasks/:id/comments', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { comment_text, parent_id } = req.body;
    if (!comment_text) return res.status(400).json({ error: 'Comment text required' });

    const { rows: taskRows } = await db.query(`
      SELECT t.id, t.title, t.verifier_id, t.creator_id, t.assignee_id, u.mentor_id as assignee_mentor_id
      FROM tasks t
      LEFT JOIN users u ON t.assignee_id = u.id
      WHERE t.id = $1
    `, [id]);
    const taskDetails = taskRows[0];
    if (!taskDetails) return res.status(404).json({ error: 'Task not found' });

    const isVerifier = taskDetails.verifier_id && Number(taskDetails.verifier_id) === Number(req.user.id);
    const isAdminOrManager = ['admin', 'manager', 'site_manager'].includes(req.user.role);
    const isCreator = taskDetails.creator_id && Number(taskDetails.creator_id) === Number(req.user.id);
    const isMentor = taskDetails.assignee_mentor_id && Number(taskDetails.assignee_mentor_id) === Number(req.user.id);

    if (!parent_id && !isAdminOrManager && !isVerifier && !isCreator && !isMentor) {
      return res.status(403).json({ error: 'Only admins, managers, creators, assigned verifiers, or supervising mentors can write reviews' });
    }

    const result = await db.query(
      'INSERT INTO admin_comments (task_id, admin_id, parent_id, comment_text) VALUES ($1, $2, $3, $4) RETURNING id',
      [id, req.user.id, parent_id || null, comment_text]
    );

    const { rows: commentRows } = await db.query(`
      SELECT ac.*, u.name as admin_name
      FROM admin_comments ac
      LEFT JOIN users u ON ac.admin_id = u.id
      WHERE ac.id = $1
    `, [result.rows[0].id]);
    const comment = commentRows[0];

    const commentMsg = `${req.user.name} reviewed/commented on task "${taskDetails.title}": "${comment_text.substring(0, 30)}${comment_text.length > 30 ? '...' : ''}"`;

    const mentionRegex = /@([a-zA-Z0-9_]+)/g;
    const extraRecipientIds = [];
    let match;
    while ((match = mentionRegex.exec(comment_text)) !== null) {
      const nameToFind = match[1].toLowerCase();
      const { rows: userRows } = await db.query("SELECT id FROM users WHERE LOWER(name) = $1", [nameToFind]);
      if (userRows[0]) {
        extraRecipientIds.push(userRows[0].id);
      }
    }

    await notifyRelevantUsers(req.user.id, commentMsg, id, extraRecipientIds);

    res.status(201).json(comment);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/tasks/:id/comments', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const taskId = Number(id);
    const { rows: taskRows } = await db.query('SELECT id, parent_id FROM tasks WHERE id = $1', [taskId]);
    const task = taskRows[0];
    if (!task) return res.json([]);

    const rootId = task.parent_id ? Number(task.parent_id) : taskId;

    const { rows: comments } = await db.query(`
      SELECT ac.*, u.name as admin_name
      FROM admin_comments ac
      LEFT JOIN users u ON ac.admin_id = u.id
      WHERE ac.task_id = $1 OR ac.task_id = $2 OR ac.task_id IN (SELECT id FROM tasks WHERE parent_id = $2)
      ORDER BY ac.parent_id IS NULL DESC, ac.created_at ASC
    `, [taskId, rootId]);
    res.json(comments);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/tasks/:id/comments/:commentId', auth, async (req, res) => {
  try {
    const { id, commentId } = req.params;
    const { comment_text } = req.body;
    if (!comment_text) return res.status(400).json({ error: 'Comment text required' });

    const { rows: commentRows } = await db.query('SELECT * FROM admin_comments WHERE id = $1 AND task_id = $2', [commentId, id]);
    const comment = commentRows[0];
    if (!comment) return res.status(404).json({ error: 'Comment not found' });

    if (req.user.role !== 'admin' && comment.admin_id !== req.user.id) {
      return res.status(403).json({ error: 'Not authorized to edit this comment' });
    }

    await db.query('UPDATE admin_comments SET comment_text = $1 WHERE id = $2', [comment_text, commentId]);

    const { rows: updatedRows } = await db.query(`
      SELECT ac.*, u.name as admin_name
      FROM admin_comments ac
      LEFT JOIN users u ON ac.admin_id = u.id
      WHERE ac.id = $1
    `, [commentId]);

    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/tasks/:id/comments/:commentId', auth, async (req, res) => {
  try {
    const { id, commentId } = req.params;

    const { rows: commentRows } = await db.query('SELECT * FROM admin_comments WHERE id = $1 AND task_id = $2', [commentId, id]);
    const comment = commentRows[0];
    if (!comment) return res.status(404).json({ error: 'Comment not found' });

    if (req.user.role !== 'admin' && comment.admin_id !== req.user.id) {
      return res.status(403).json({ error: 'Not authorized to delete this comment' });
    }

    await db.query('DELETE FROM admin_comments WHERE id = $1 OR parent_id = $2', [commentId, commentId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DASHBOARD STATS ────────────────────────────────────────────
router.get('/dashboard/stats', auth, adminOrManager, async (req, res) => {
  try {
    const { rows: r1 } = await db.query('SELECT COUNT(*) as cnt FROM tasks WHERE (parent_id IS NULL OR id = parent_id)');
    const totalTasks = r1[0].cnt;
    const { rows: r2 } = await db.query("SELECT COUNT(*) as cnt FROM users WHERE role != 'admin'");
    const totalTeamMembers = r2[0].cnt;
    const { rows: r3 } = await db.query("SELECT COUNT(*) as cnt FROM users WHERE role = 'manager'");
    const totalManagers = r3[0].cnt;

    const { rows: r4 } = await db.query('SELECT ROUND(AVG(progress_percent), 0) as avg FROM tasks WHERE (parent_id IS NULL OR id = parent_id)');
    const avgCompletion = r4[0].avg;

    const { rows: statusBreakdown } = await db.query(`
      SELECT status, COUNT(*) as cnt FROM tasks WHERE (parent_id IS NULL OR id = parent_id) GROUP BY status
    `);

    const { rows: recentTasks } = await db.query(`
      SELECT t.id, t.title, t.status, t.priority,
        u.name as assignee_name, t.due_date, t.color
      FROM tasks t
      LEFT JOIN users u ON t.assignee_id = u.id
      ORDER BY t.created_at DESC LIMIT 5
    `);

    res.json({
      totalTasks: parseInt(totalTasks) || 0,
      totalEmployees: parseInt(totalTeamMembers) || 0,
      totalTeamMembers: parseInt(totalTeamMembers) || 0,
      totalManagers: parseInt(totalManagers) || 0,
      avgCompletion: parseInt(avgCompletion) || 0,
      statusBreakdown,
      recentTasks,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DAILY LOGS ──────────────────────────────────────────────────
router.get('/tasks/:id/daily-logs', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const taskId = Number(id);
    const { rows: taskRows } = await db.query('SELECT id, parent_id FROM tasks WHERE id = $1', [taskId]);
    const task = taskRows[0];
    if (!task) return res.json([]);
    
    const rootId = task.parent_id ? Number(task.parent_id) : taskId;

    const logQuery = `
      SELECT dl.*, u.name as user_name, u.role as user_role,
        (SELECT COUNT(*) FROM task_daily_log_reactions WHERE log_id = dl.id AND reaction_type = 'like') as likes_count,
        (SELECT reaction_type FROM task_daily_log_reactions WHERE log_id = dl.id AND user_id = $1) as user_reaction
      FROM task_daily_logs dl
      LEFT JOIN users u ON dl.user_id = u.id
      WHERE dl.task_id = $2 OR dl.task_id = $3 OR dl.task_id IN (SELECT id FROM tasks WHERE parent_id = $3)
      ORDER BY dl.log_date DESC, dl.created_at DESC
    `;
    const queryParams = [req.user.id, taskId, rootId];

    const { rows: logs } = await db.query(logQuery, queryParams);

    const logsWithLikesAndComments = [];
    for (const log of logs) {
      const { rows: likes } = await db.query(`
        SELECT u.name
        FROM task_daily_log_reactions r
        JOIN users u ON r.user_id = u.id
        WHERE r.log_id = $1 AND r.reaction_type = 'like'
      `, [log.id]);
      log.liked_by_names = likes.map(l => l.name);

      const { rows: comments } = await db.query(`
        SELECT c.*, u.name as user_name, u.role as user_role
        FROM task_daily_log_comments c
        LEFT JOIN users u ON c.user_id = u.id
        WHERE c.log_id = $1
        ORDER BY c.created_at ASC
      `, [log.id]);
      logsWithLikesAndComments.push({ ...log, comments });
    }

    res.json(logsWithLikesAndComments);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/tasks/:id/daily-logs', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const taskId = Number(id);
    const { log_date, content } = req.body;
    if (!content) return res.status(400).json({ error: 'Content required' });
    if (!log_date) return res.status(400).json({ error: 'Log date required' });

    const { rows: taskRows } = await db.query('SELECT id, parent_id, title FROM tasks WHERE id = $1', [taskId]);
    const task = taskRows[0];
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const { rows: existingRows } = await db.query(`
      SELECT id FROM task_daily_logs 
      WHERE task_id = $1 AND user_id = $2 AND log_date = $3
    `, [taskId, req.user.id, log_date]);
    const existing = existingRows[0];

    let logId;
    if (existing) {
      await db.query('UPDATE task_daily_logs SET content = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [content, existing.id]);
      logId = existing.id;
    } else {
      const result = await db.query('INSERT INTO task_daily_logs (task_id, user_id, log_date, content) VALUES ($1, $2, $3, $4) RETURNING id', [taskId, req.user.id, log_date, content]);
      logId = result.rows[0].id;
    }
    await db.query('UPDATE tasks SET updated_at = CURRENT_TIMESTAMP WHERE id = $1 OR parent_id = $1 OR id = (SELECT parent_id FROM tasks WHERE id = $1)', [taskId]);

    const { rows: logRows } = await db.query(`
      SELECT dl.*, u.name as user_name, u.role as user_role,
        0 as likes_count, NULL as user_reaction
      FROM task_daily_logs dl
      LEFT JOIN users u ON dl.user_id = u.id
      WHERE dl.id = $1
    `, [logId]);
    const log = logRows[0];
    log.comments = [];
    log.liked_by_names = [];

    const isUpdate = !!existing;
    const msg = `${req.user.name} ${isUpdate ? 'updated daily log' : 'added daily log'} for task "${task.title}" on ${log_date}`;
    await notifyRelevantUsers(req.user.id, msg, id);

    res.json(log);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/tasks/:id/daily-logs/:logId', auth, async (req, res) => {
  try {
    const { logId } = req.params;
    const { rows: logRows } = await db.query('SELECT * FROM task_daily_logs WHERE id = $1', [logId]);
    const log = logRows[0];
    if (!log) return res.status(404).json({ error: 'Log not found' });

    if (log.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the author can delete this log' });
    }

    await db.query('DELETE FROM task_daily_logs WHERE id = $1', [logId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/tasks/:id/daily-logs/:logId/react', auth, async (req, res) => {
  try {
    const { logId } = req.params;

    const { rows: logRows } = await db.query('SELECT * FROM task_daily_logs WHERE id = $1', [logId]);
    const log = logRows[0];
    if (!log) return res.status(404).json({ error: 'Daily log not found' });

    const { rows: existingRows } = await db.query("SELECT id FROM task_daily_log_reactions WHERE log_id = $1 AND user_id = $2 AND reaction_type = 'like'", [logId, req.user.id]);
    const existing = existingRows[0];

    if (existing) {
      await db.query('DELETE FROM task_daily_log_reactions WHERE id = $1', [existing.id]);
    } else {
      await db.query("INSERT INTO task_daily_log_reactions (log_id, user_id, reaction_type) VALUES ($1, $2, 'like')", [logId, req.user.id]);
    }

    const { rows: countsRows } = await db.query(`
      SELECT 
        (SELECT COUNT(*) FROM task_daily_log_reactions WHERE log_id = $1 AND reaction_type = 'like') as likes_count,
        (SELECT reaction_type FROM task_daily_log_reactions WHERE log_id = $2 AND user_id = $3) as user_reaction
    `, [logId, logId, req.user.id]);
    const counts = countsRows[0];

    const { rows: likes } = await db.query(`
      SELECT u.name
      FROM task_daily_log_reactions r
      JOIN users u ON r.user_id = u.id
      WHERE r.log_id = $1 AND r.reaction_type = 'like'
    `, [logId]);
    counts.liked_by_names = likes.map(l => l.name);

    res.json(counts);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/tasks/:id/daily-logs/:logId/comments', auth, async (req, res) => {
  try {
    const { id: taskId, logId } = req.params;
    const { comment_text } = req.body;
    if (!comment_text) return res.status(400).json({ error: 'Comment text required' });

    const { rows: logRows } = await db.query('SELECT * FROM task_daily_logs WHERE id = $1', [logId]);
    const log = logRows[0];
    if (!log) return res.status(404).json({ error: 'Daily log not found' });

    const result = await db.query('INSERT INTO task_daily_log_comments (log_id, user_id, comment_text) VALUES ($1, $2, $3) RETURNING id', [logId, req.user.id, comment_text]);

    const { rows: commentRows } = await db.query(`
      SELECT c.*, u.name as user_name, u.role as user_role
      FROM task_daily_log_comments c
      LEFT JOIN users u ON c.user_id = u.id
      WHERE c.id = $1
    `, [result.rows[0].id]);
    const comment = commentRows[0];

    const { rows: taskRows } = await db.query('SELECT title FROM tasks WHERE id = $1', [taskId]);
    const task = taskRows[0];
    const msg = `${req.user.name} commented on daily log of task "${task.title}": "${comment_text.substring(0, 30)}${comment_text.length > 30 ? '...' : ''}"`;
    await notifyRelevantUsers(req.user.id, msg, taskId);

    res.status(201).json(comment);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/tasks/:id/daily-logs/:logId/comments/:commentId', auth, async (req, res) => {
  try {
    const { commentId } = req.params;
    const { rows: commentRows } = await db.query('SELECT * FROM task_daily_log_comments WHERE id = $1', [commentId]);
    const comment = commentRows[0];
    if (!comment) return res.status(404).json({ error: 'Comment not found' });

    if (req.user.role !== 'admin' && comment.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Not authorized to delete this comment' });
    }

    await db.query('DELETE FROM task_daily_log_comments WHERE id = $1', [commentId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── NOTIFICATIONS ──────────────────────────────────────────────
router.get('/notifications', auth, async (req, res) => {
  try {
    const { rows: list } = await db.query(`
      SELECT * FROM (
        SELECT n.*, t.title as task_title, l.title as lead_title,
          ROW_NUMBER() OVER (
            PARTITION BY n.user_id, n.message, COALESCE(n.task_id, 0), COALESCE(n.lead_id, 0), date_trunc('minute', n.created_at)
            ORDER BY n.created_at DESC
          ) as rn
        FROM notifications n
        LEFT JOIN tasks t ON n.task_id = t.id
        LEFT JOIN sales_leads l ON n.lead_id = l.id
        WHERE n.user_id = $1 
      ) sub
      WHERE rn = 1
      ORDER BY created_at DESC 
      LIMIT 100
    `, [req.user.id]);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/notifications/sse', (req, res) => {
  const token = req.query.token;
  if (!token) return res.status(401).end();

  let userId;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    userId = decoded.id;
    if (inactiveUserIds.has(Number(userId))) {
      return res.status(403).end();
    }
  } catch {
    return res.status(401).end();
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const client = { userId, res };
  sseClients.push(client);

  const keepAlive = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients = sseClients.filter(c => c !== client);
    res.end();
  });
});

router.put('/notifications/:id/read', auth, async (req, res) => {
  try {
    await db.query('UPDATE notifications SET is_read = 1 WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/notifications/read-all', auth, async (req, res) => {
  try {
    await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = $1', [req.user.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/notifications/:id', auth, async (req, res) => {
  try {
    await db.query('DELETE FROM notifications WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/notifications', auth, async (req, res) => {
  try {
    await db.query('DELETE FROM notifications WHERE user_id = $1', [req.user.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/tasks/:id/explanations', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const taskId = Number(id);
    const { rows: taskRows } = await db.query('SELECT id, parent_id FROM tasks WHERE id = $1', [taskId]);
    const task = taskRows[0];
    if (!task) return res.json([]);

    const rootId = task.parent_id ? Number(task.parent_id) : taskId;

    const { rows: explanations } = await db.query(`
      SELECT te.*, u.name as user_name, u.role as user_role
      FROM task_explanations te
      LEFT JOIN users u ON te.user_id = u.id
      WHERE te.task_id = $1 OR te.task_id = $2 OR te.task_id IN (SELECT id FROM tasks WHERE parent_id = $2)
      ORDER BY te.created_at DESC
    `, [taskId, rootId]);
    res.json(explanations);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/tasks/:id/explanations', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { explanation_text } = req.body;
    if (!explanation_text) return res.status(400).json({ error: 'Explanation text is required' });

    const { rows: countRows } = await db.query('SELECT COUNT(*) as count FROM task_explanations WHERE task_id = $1 AND user_id = $2', [id, req.user.id]);
    const count = countRows[0].count;
    if (count >= 3) {
      return res.status(400).json({ error: 'You have reached the limit of 3 logical explanations for this task.' });
    }

    const result = await db.query('INSERT INTO task_explanations (task_id, user_id, explanation_text) VALUES ($1, $2, $3) RETURNING id', [id, req.user.id, explanation_text]);

    const { rows: newExpRows } = await db.query(`
      SELECT te.*, u.name as user_name, u.role as user_role
      FROM task_explanations te
      LEFT JOIN users u ON te.user_id = u.id
      WHERE te.id = $1
    `, [result.rows[0].id]);

    res.status(201).json(newExpRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/tasks/:id/explanations/:expId', auth, async (req, res) => {
  try {
    const { expId } = req.params;
    const { explanation_text } = req.body;
    if (!explanation_text) return res.status(400).json({ error: 'Explanation text is required' });

    const { rows: expRows } = await db.query('SELECT * FROM task_explanations WHERE id = $1', [expId]);
    const exp = expRows[0];
    if (!exp) return res.status(404).json({ error: 'Explanation not found' });
    if (exp.user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Not authorized to update this explanation' });
    }

    await db.query('UPDATE task_explanations SET explanation_text = $1 WHERE id = $2', [explanation_text, expId]);

    const { rows: updatedRows } = await db.query(`
      SELECT te.*, u.name as user_name, u.role as user_role
      FROM task_explanations te
      LEFT JOIN users u ON te.user_id = u.id
      WHERE te.id = $1
    `, [expId]);

    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/tasks/:id/explanations/:expId', auth, async (req, res) => {
  try {
    const { expId } = req.params;
    const { rows: expRows } = await db.query('SELECT * FROM task_explanations WHERE id = $1', [expId]);
    const exp = expRows[0];
    if (!exp) return res.status(404).json({ error: 'Explanation not found' });
    if (req.user.role !== 'admin' && exp.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Not authorized to delete this explanation' });
    }
    await db.query('DELETE FROM task_explanations WHERE id = $1', [expId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DEPENDENCIES ────────────────────────────────────────────────
router.get('/dependencies/pending', auth, async (req, res) => {
  try {
    let pending;
    if (['admin', 'manager'].includes(req.user.role)) {
      const { rows } = await db.query(`
        SELECT d.*, t.title as task_title, r.name as requester_name, r.email as requester_email,
          tg.name as tagee_name, tg.email as tagee_email
        FROM task_dependencies d
        LEFT JOIN tasks t ON d.task_id = t.id
        LEFT JOIN users r ON d.requester_id = r.id
        LEFT JOIN users tg ON d.tagee_id = tg.id
        WHERE d.status IN ('pending', 'resolved')
        ORDER BY d.created_at DESC
      `);
      pending = rows;
    } else {
      const { rows } = await db.query(`
        SELECT d.*, t.title as task_title, r.name as requester_name, r.email as requester_email,
          tg.name as tagee_name, tg.email as tagee_email
        FROM task_dependencies d
        LEFT JOIN tasks t ON d.task_id = t.id
        LEFT JOIN users r ON d.requester_id = r.id
        LEFT JOIN users tg ON d.tagee_id = tg.id
        WHERE d.tagee_id = $1 AND d.status = 'pending'
        ORDER BY d.created_at DESC
      `, [req.user.id]);
      pending = rows;
    }
    res.json(pending);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/tasks/:id/dependencies', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const taskId = Number(id);
    const { rows: taskRows } = await db.query('SELECT id, parent_id FROM tasks WHERE id = $1', [taskId]);
    const task = taskRows[0];
    if (!task) return res.json([]);

    const rootId = task.parent_id ? Number(task.parent_id) : taskId;

    const { rows: deps } = await db.query(`
      SELECT d.*, 
        r.name as requester_name, r.role as requester_role, r.email as requester_email,
        t.name as tagee_name, t.role as tagee_role, t.email as tagee_email
      FROM task_dependencies d
      LEFT JOIN users r ON d.requester_id = r.id
      LEFT JOIN users t ON d.tagee_id = t.id
      WHERE d.task_id = $1 OR d.task_id = $2 OR d.task_id IN (SELECT id FROM tasks WHERE parent_id = $2)
      ORDER BY d.created_at ASC
    `, [taskId, rootId]);
    res.json(deps);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/tasks/:id/dependencies', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { tagee_id, dependency_text } = req.body;
    if (!tagee_id || !dependency_text || !dependency_text.trim()) {
      return res.status(400).json({ error: 'Tagged person and description are required' });
    }

    const info = await db.query(`
      INSERT INTO task_dependencies (task_id, requester_id, tagee_id, dependency_text)
      VALUES ($1, $2, $3, $4) RETURNING id
    `, [id, req.user.id, tagee_id, dependency_text]);

    const { rows: taskRows } = await db.query('SELECT title FROM tasks WHERE id = $1', [id]);
    const task = taskRows[0];
    const msg = `${req.user.name} tagged you for a dependency on task: "${task ? task.title : 'Task'}"`;
    await createNotification(tagee_id, req.user.id, msg, id);

    const { rows: createdRows } = await db.query(`
      SELECT d.*, 
        r.name as requester_name, r.role as requester_role, r.email as requester_email,
        t.name as tagee_name, t.role as tagee_role, t.email as tagee_email
      FROM task_dependencies d
      LEFT JOIN users r ON d.requester_id = r.id
      LEFT JOIN users t ON d.tagee_id = t.id
      WHERE d.id = $1
    `, [info.rows[0].id]);

    res.status(201).json(createdRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/tasks/:id/dependencies/:depId/reply', auth, async (req, res) => {
  try {
    const { id, depId } = req.params;
    const { reply_text } = req.body;
    if (!reply_text || !reply_text.trim()) {
      return res.status(400).json({ error: 'Reply text is required' });
    }

    const { rows: depRows } = await db.query('SELECT * FROM task_dependencies WHERE id = $1 AND task_id = $2', [depId, id]);
    const dep = depRows[0];
    if (!dep) {
      return res.status(404).json({ error: 'Dependency not found' });
    }

    if (Number(dep.tagee_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'Only the tagged person can reply to this dependency' });
    }

    await db.query(`
      UPDATE task_dependencies
      SET reply_text = $1, status = 'resolved', resolved_at = CURRENT_TIMESTAMP
      WHERE id = $2
    `, [reply_text, depId]);

    const { rows: taskRows } = await db.query('SELECT title FROM tasks WHERE id = $1', [id]);
    const task = taskRows[0];
    const msg = `${req.user.name} resolved the dependency on task: "${task ? task.title : 'Task'}"`;
    await createNotification(dep.requester_id, req.user.id, msg, id);

    const { rows: updatedRows } = await db.query(`
      SELECT d.*, 
        r.name as requester_name, r.role as requester_role, r.email as requester_email,
        t.name as tagee_name, t.role as tagee_role, t.email as tagee_email
      FROM task_dependencies d
      LEFT JOIN users r ON d.requester_id = r.id
      LEFT JOIN users t ON d.tagee_id = t.id
      WHERE d.id = $1
    `, [depId]);

    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/tasks/:id/dependencies/:depId/confirm', auth, async (req, res) => {
  try {
    const { id, depId } = req.params;
    if (!['admin', 'manager'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Only admins and managers can confirm dependencies' });
    }

    const { rows: depRows } = await db.query('SELECT * FROM task_dependencies WHERE id = $1 AND task_id = $2', [depId, id]);
    const dep = depRows[0];
    if (!dep) {
      return res.status(404).json({ error: 'Dependency not found' });
    }

    await db.query(`
      UPDATE task_dependencies
      SET status = 'confirmed'
      WHERE id = $1
    `, [depId]);

    const { rows: taskRows } = await db.query('SELECT title FROM tasks WHERE id = $1', [id]);
    const task = taskRows[0];
    const msg = `${req.user.name} confirmed resolution of the dependency on task: "${task ? task.title : 'Task'}"`;
    await createNotification(dep.tagee_id, req.user.id, msg, id);
    await createNotification(dep.requester_id, req.user.id, msg, id);

    const { rows: updatedRows } = await db.query(`
      SELECT d.*, 
        r.name as requester_name, r.role as requester_role, r.email as requester_email,
        t.name as tagee_name, t.role as tagee_role, t.email as tagee_email
      FROM task_dependencies d
      LEFT JOIN users r ON d.requester_id = r.id
      LEFT JOIN users t ON d.tagee_id = t.id
      WHERE d.id = $1
    `, [depId]);

    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── PROJECTS ───────────────────────────────────────────────────
router.get('/projects', auth, async (req, res) => {
  try {
    let sql;
    let params = [];
    if (req.user.role === 'admin') {
      sql = `
        SELECT p.*,
          (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) as member_count,
          (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND (t.parent_id IS NULL OR t.id = t.parent_id)) as task_count
        FROM projects p
        ORDER BY p.created_at DESC
      `;
    } else {
      sql = `
        SELECT p.*,
          (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) as member_count,
          (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND (t.parent_id IS NULL OR t.id = t.parent_id)) as task_count
        FROM projects p
        JOIN project_members pm ON p.id = pm.project_id
        WHERE pm.user_id = $1
        ORDER BY p.created_at DESC
      `;
      params.push(req.user.id);
    }
    const { rows } = await db.query(sql, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/projects', auth, adminOnly, async (req, res) => {
  try {
    const { name, description, status, product_line, product_line_other } = req.body;
    if (!name) return res.status(400).json({ error: 'Name required' });
    
    const result = await db.query(`
      INSERT INTO projects (name, description, status, creator_id, product_line, product_line_other)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING id
    `, [
      name,
      description || '',
      status || 'active',
      req.user.id,
      product_line || 'general',
      product_line === 'other' ? (product_line_other || '') : ''
    ]);
    
    const { rows } = await db.query(`
      SELECT p.*, 0 as member_count, 0 as task_count
      FROM projects p WHERE p.id = $1
    `, [result.rows[0].id]);
    
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/projects/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, status, product_line, product_line_other } = req.body;
    if (!name) return res.status(400).json({ error: 'Name required' });
    
    const result = await db.query(`
      UPDATE projects SET
        name = $1,
        description = $2,
        status = $3,
        product_line = COALESCE($4, product_line),
        product_line_other = COALESCE($5, product_line_other),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $6 RETURNING id
    `, [
      name,
      description || '',
      status || 'active',
      product_line !== undefined ? (product_line || 'general') : null,
      product_line !== undefined ? (product_line === 'other' ? (product_line_other || '') : '') : null,
      id
    ]);
    
    if (result.rowCount === 0) return res.status(404).json({ error: 'Project not found' });
    
    const { rows } = await db.query(`
      SELECT p.*,
        (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) as member_count,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND (t.parent_id IS NULL OR t.id = t.parent_id)) as task_count
      FROM projects p WHERE p.id = $1
    `, [id]);
    
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/projects/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await db.query('DELETE FROM projects WHERE id = $1', [id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Project not found' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/projects/:id/members', auth, async (req, res) => {
  try {
    const { id } = req.params;
    
    if (req.user.role !== 'admin') {
      const { rows: membership } = await db.query('SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2', [id, req.user.id]);
      if (membership.length === 0) return res.status(403).json({ error: 'Not a member of this project' });
    }

    const { rows } = await db.query(`
      SELECT u.id, u.name, u.email, u.role, u.department, u.avatar_url, 
             pm.can_access_inventory, pm.can_access_documents, pm.added_at
      FROM project_members pm
      JOIN users u ON pm.user_id = u.id
      WHERE pm.project_id = $1
      ORDER BY u.name
    `, [id]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/projects/:id/members', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { user_id, can_access_inventory, can_access_documents } = req.body;
    if (!user_id) return res.status(400).json({ error: 'user_id required' });
    
    await db.query(`
      INSERT INTO project_members (project_id, user_id, can_access_inventory, can_access_documents)
      VALUES ($1, $2, $3, $4) 
      ON CONFLICT (project_id, user_id) 
      DO UPDATE SET can_access_inventory = EXCLUDED.can_access_inventory, can_access_documents = EXCLUDED.can_access_documents
    `, [id, user_id, can_access_inventory === true, can_access_documents === true]);
    
    const { rows } = await db.query(`
      SELECT u.id, u.name, u.email, u.role, u.department, u.avatar_url, 
             pm.can_access_inventory, pm.can_access_documents, pm.added_at
      FROM project_members pm
      JOIN users u ON pm.user_id = u.id
      WHERE pm.project_id = $1 AND pm.user_id = $2
    `, [id, user_id]);
    
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/projects/:id/members/:userId/permissions', auth, adminOnly, async (req, res) => {
  try {
    const { id, userId } = req.params;
    const { can_access_inventory, can_access_documents } = req.body;
    
    const { rows } = await db.query(`
      UPDATE project_members
      SET can_access_inventory = $1, can_access_documents = $2
      WHERE project_id = $3 AND user_id = $4
      RETURNING *
    `, [can_access_inventory === true, can_access_documents === true, id, userId]);
    
    if (rows.length === 0) return res.status(404).json({ error: 'Member not found in project' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/projects/:id/members/:userId', auth, adminOnly, async (req, res) => {
  try {
    const { id, userId } = req.params;
    await db.query('DELETE FROM project_members WHERE project_id = $1 AND user_id = $2', [id, userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── SITE INVENTORY ENDPOINTS ───────────────────────────────────────
router.get('/inventory/master', auth, async (req, res) => {
  try {
    const { rows } = await db.query('SELECT * FROM inventory_master ORDER BY category, name');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/inventory/master', auth, adminOnly, async (req, res) => {
  try {
    const { name, category, unit, description } = req.body;
    if (!name) return res.status(400).json({ error: 'Name required' });
    const { rows } = await db.query(
      'INSERT INTO inventory_master (name, category, unit, description) VALUES ($1, $2, $3, $4) RETURNING *',
      [name, category || 'General', unit || 'pcs', description || '']
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/inventory/master/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, category, unit, description } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Item name is required' });
    const { rows } = await db.query(
      'UPDATE inventory_master SET name = $1, category = $2, unit = $3, description = $4 WHERE id = $5 RETURNING *',
      [name.trim(), category || 'General', unit || 'pcs', description || '', id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Item not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/inventory/master/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    await db.query('DELETE FROM inventory_master WHERE id = $1', [id]);
    res.json({ success: true, message: 'Item deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/projects/:id/inventory', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: items } = await db.query('SELECT * FROM inventory_master ORDER BY category, name');
    const { rows: receipts } = await db.query(`
      SELECT r.*, im.name as item_name, im.unit as item_unit, 
             u.name as receiver_name, m.name as manager_name, adm.name as admin_name
      FROM project_material_receipts r
      JOIN inventory_master im ON r.item_id = im.id
      LEFT JOIN users u ON r.received_by = u.id
      LEFT JOIN users m ON r.manager_user_id = m.id
      LEFT JOIN users adm ON r.admin_user_id = adm.id
      WHERE r.project_id = $1 ORDER BY r.created_at DESC
    `, [id]);
    const { rows: usage } = await db.query(`
      SELECT u.*, im.name as item_name, im.unit as item_unit, t.title as task_title, usr.name as logger_name,
             m.name as manager_name, adm.name as admin_name
      FROM project_material_usage u
      JOIN inventory_master im ON u.item_id = im.id
      LEFT JOIN tasks t ON u.task_id = t.id
      LEFT JOIN users usr ON u.logged_by = usr.id
      LEFT JOIN users m ON u.manager_user_id = m.id
      LEFT JOIN users adm ON u.admin_user_id = adm.id
      WHERE u.project_id = $1 ORDER BY u.created_at DESC
    `, [id]);
    const { rows: scrap } = await db.query(`
      SELECT s.*, im.name as item_name, im.unit as item_unit, u.name as logger_name,
             m.name as manager_name, adm.name as admin_name
      FROM project_material_scrap s
      JOIN inventory_master im ON s.item_id = im.id
      LEFT JOIN users u ON s.logged_by = u.id
      LEFT JOIN users m ON s.manager_user_id = m.id
      LEFT JOIN users adm ON s.admin_user_id = adm.id
      WHERE s.project_id = $1 ORDER BY s.created_at DESC
    `, [id]);
    const { rows: audits } = await db.query(`
      SELECT a.*, im.name as item_name, im.unit as item_unit, 
             u.name as auditor_name, v.name as verifier_name
      FROM project_physical_audits a
      JOIN inventory_master im ON a.item_id = im.id
      LEFT JOIN users u ON a.audited_by = u.id
      LEFT JOIN users v ON a.verified_by = v.id
      WHERE a.project_id = $1 ORDER BY a.created_at DESC
    `, [id]);

    const summaryMap = {};
    for (const item of items) {
      summaryMap[item.id] = {
        item_id: item.id,
        name: item.name,
        category: item.category,
        unit: item.unit,
        description: item.description,
        total_received: 0,
        total_used: 0,
        total_scrapped: 0,
        in_stock: 0,
        latest_audit: null
      };
    }

    // Only count APPROVED receipts, usage, and scrap into live store balance!
    for (const r of receipts) {
      if (summaryMap[r.item_id] && r.status === 'approved') {
        summaryMap[r.item_id].total_received += Number(r.qty_received);
      }
    }
    for (const u of usage) {
      if (summaryMap[u.item_id] && u.status === 'approved') {
        summaryMap[u.item_id].total_used += Number(u.qty_used);
      }
    }
    for (const s of scrap) {
      if (summaryMap[s.item_id] && s.status === 'approved') {
        summaryMap[s.item_id].total_scrapped += Number(s.qty_scrapped);
      }
    }

    // Attach latest verified or active audit per item
    for (const a of audits) {
      if (summaryMap[a.item_id] && !summaryMap[a.item_id].latest_audit) {
        summaryMap[a.item_id].latest_audit = a;
      }
    }

    const balances = Object.values(summaryMap).map(b => {
      b.in_stock = Math.max(0, b.total_received - b.total_used - b.total_scrapped);
      return b;
    });

    const pendingManagerReceipts = receipts.filter(r => r.status === 'pending_manager');
    const pendingAdminReceipts = receipts.filter(r => r.status === 'pending_admin');

    const pendingManagerUsage = usage.filter(u => u.status === 'pending_manager');
    const pendingAdminUsage = usage.filter(u => u.status === 'pending_admin');

    const pendingManagerScrap = scrap.filter(s => s.status === 'pending_manager');
    const pendingAdminScrap = scrap.filter(s => s.status === 'pending_admin');

    const pendingAudits = audits.filter(a => a.status === 'pending');

    const mySubmissions = {
      receipts: receipts.filter(r => r.received_by === req.user.id && ['pending_manager', 'pending_admin', 'rejected'].includes(r.status)),
      usage: usage.filter(u => u.logged_by === req.user.id && ['pending_manager', 'pending_admin', 'rejected'].includes(u.status)),
      scrap: scrap.filter(s => s.logged_by === req.user.id && ['pending_manager', 'pending_admin', 'rejected'].includes(s.status)),
      audits: audits.filter(a => a.audited_by === req.user.id && ['pending', 'rejected'].includes(a.status))
    };

    res.json({ 
      balances, 
      receipts, 
      pendingManagerReceipts, 
      pendingAdminReceipts, 
      pendingManagerUsage,
      pendingAdminUsage,
      pendingManagerScrap,
      pendingAdminScrap,
      pendingAudits, 
      mySubmissions, 
      usage, 
      scrap, 
      audits 
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/projects/:id/inventory/inward', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { item_id, qty_received, challan_number, challan_photo, notes } = req.body;
    if (!item_id || !qty_received || Number(qty_received) <= 0) {
      return res.status(400).json({ error: 'Valid item_id and positive qty_received required' });
    }

    // Duplicate DC check per project and item (allows multiple different items under the same Delivery Challan)
    if (challan_number && challan_number.trim()) {
      const existing = await db.query(
        `SELECT id FROM project_material_receipts WHERE project_id = $1 AND item_id = $2 AND LOWER(TRIM(challan_number)) = LOWER(TRIM($3)) AND status != 'rejected'`,
        [id, item_id, challan_number.trim()]
      );
      if (existing.rows.length > 0) {
        return res.status(409).json({ 
          error: `Duplicate Entry! This material on DC #${challan_number.trim()} has already been logged for this project.` 
        });
      }
    }
    
    // Admin logs are auto-approved; Manager logs go to pending_admin; Site Manager & Employees go to pending_manager
    const initialStatus = req.user.role === 'admin' ? 'approved' :
                          req.user.role === 'manager' ? 'pending_admin' : 'pending_manager';

    const { rows } = await db.query(`
      INSERT INTO project_material_receipts 
        (project_id, item_id, qty_received, challan_number, challan_photo, notes, status, received_by, manager_user_id, admin_user_id, verified_at, admin_verified_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *
    `, [
      id, 
      item_id, 
      Number(qty_received), 
      challan_number || '', 
      challan_photo || '', 
      notes || '', 
      initialStatus, 
      req.user.id,
      req.user.role === 'manager' ? req.user.id : null,
      initialStatus === 'approved' ? req.user.id : null,
      req.user.role === 'manager' ? new Date() : null,
      initialStatus === 'approved' ? new Date() : null
    ]);

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Resubmit Rejected Material Receipt
router.put('/projects/:id/inventory/receipts/:receiptId/resubmit', auth, async (req, res) => {
  try {
    const { id, receiptId } = req.params;
    const { qty_received, challan_number, challan_photo, notes } = req.body;

    const { rows } = await db.query(`
      UPDATE project_material_receipts
      SET qty_received = COALESCE($1, qty_received),
          challan_number = COALESCE($2, challan_number),
          challan_photo = COALESCE($3, challan_photo),
          notes = COALESCE($4, notes),
          status = 'pending_manager',
          rejection_reason = ''
      WHERE id = $5 AND project_id = $6 AND received_by = $7
      RETURNING *
    `, [qty_received ? Number(qty_received) : null, challan_number, challan_photo, notes, receiptId, id, req.user.id]);

    if (rows.length === 0) return res.status(404).json({ error: 'Receipt not found or permission denied' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2-Tier Inward Receipt Verification Endpoint (Manager or Admin)
router.put('/projects/:id/inventory/receipts/:receiptId/verify', auth, adminOrManager, async (req, res) => {
  try {
    const { id, receiptId } = req.params;
    const { action, rejection_reason } = req.body; // 'manager_verify' | 'admin_approve' | 'reject'
    if (!['manager_verify', 'admin_approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'Action must be manager_verify, admin_approve, or reject' });
    }

    let queryText = '';
    let params = [];

    if (action === 'manager_verify') {
      if (req.user.role !== 'manager' && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Tier 1 Verification must be performed by a Manager or Admin' });
      }
      queryText = `
        UPDATE project_material_receipts
        SET status = 'pending_admin', manager_user_id = $1, verified_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, receiptId, id];
    } else if (action === 'admin_approve') {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required for final approval' });
      }
      queryText = `
        UPDATE project_material_receipts
        SET status = 'approved', admin_user_id = $1, admin_verified_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, receiptId, id];
    } else if (action === 'reject') {
      queryText = `
        UPDATE project_material_receipts
        SET status = 'rejected', rejection_reason = $1, manager_user_id = $2, verified_at = CURRENT_TIMESTAMP
        WHERE id = $3 AND project_id = $4
        RETURNING *
      `;
      params = [rejection_reason || 'Rejected by verifier', req.user.id, receiptId, id];
    }

    const { rows } = await db.query(queryText, params);
    if (rows.length === 0) return res.status(404).json({ error: 'Receipt not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Log Installation / Usage (Requires Verification)
router.post('/projects/:id/inventory/usage', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { item_id, task_id, qty_used, installed_location, notes } = req.body;
    if (!item_id || !qty_used || Number(qty_used) <= 0) {
      return res.status(400).json({ error: 'Valid item_id and positive qty_used required' });
    }

    // Admin logs are auto-approved; Manager logs go to pending_admin; Employees go to pending_manager
    const initialStatus = req.user.role === 'admin' ? 'approved' :
                          req.user.role === 'manager' ? 'pending_admin' : 'pending_manager';

    const { rows } = await db.query(`
      INSERT INTO project_material_usage 
        (project_id, task_id, item_id, qty_used, installed_location, notes, status, logged_by, manager_user_id, admin_user_id, verified_at, admin_verified_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *
    `, [
      id, 
      task_id || null, 
      item_id, 
      Number(qty_used), 
      installed_location || '', 
      notes || '',
      initialStatus,
      req.user.id,
      req.user.role === 'manager' ? req.user.id : null,
      initialStatus === 'approved' ? req.user.id : null,
      req.user.role === 'manager' ? new Date() : null,
      initialStatus === 'approved' ? new Date() : null
    ]);

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Verify Installation / Usage (Manager or Admin)
router.put('/projects/:id/inventory/usage/:usageId/verify', auth, adminOrManager, async (req, res) => {
  try {
    const { id, usageId } = req.params;
    const { action, rejection_reason } = req.body; // 'manager_verify' | 'admin_approve' | 'reject'
    if (!['manager_verify', 'admin_approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'Action must be manager_verify, admin_approve, or reject' });
    }

    let queryText = '';
    let params = [];

    if (action === 'manager_verify') {
      if (req.user.role !== 'manager' && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Tier 1 Verification must be performed by a Manager or Admin' });
      }
      queryText = `
        UPDATE project_material_usage
        SET status = 'pending_admin', manager_user_id = $1, verified_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, usageId, id];
    } else if (action === 'admin_approve') {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required for final approval' });
      }
      queryText = `
        UPDATE project_material_usage
        SET status = 'approved', admin_user_id = $1, admin_verified_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, usageId, id];
    } else if (action === 'reject') {
      queryText = `
        UPDATE project_material_usage
        SET status = 'rejected', rejection_reason = $1, manager_user_id = $2, verified_at = CURRENT_TIMESTAMP
        WHERE id = $3 AND project_id = $4
        RETURNING *
      `;
      params = [rejection_reason || 'Rejected by verifier', req.user.id, usageId, id];
    }

    const { rows } = await db.query(queryText, params);
    if (rows.length === 0) return res.status(404).json({ error: 'Usage record not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Resubmit Rejected Installation Usage
router.put('/projects/:id/inventory/usage/:usageId/resubmit', auth, async (req, res) => {
  try {
    const { id, usageId } = req.params;
    const { qty_used, installed_location, notes } = req.body;

    const { rows } = await db.query(`
      UPDATE project_material_usage
      SET qty_used = COALESCE($1, qty_used),
          installed_location = COALESCE($2, installed_location),
          notes = COALESCE($3, notes),
          status = 'pending_manager',
          rejection_reason = ''
      WHERE id = $4 AND project_id = $5 AND logged_by = $6
      RETURNING *
    `, [qty_used ? Number(qty_used) : null, installed_location, notes, usageId, id, req.user.id]);

    if (rows.length === 0) return res.status(404).json({ error: 'Usage record not found or permission denied' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Log Scrap / Damage (Requires Verification)
router.post('/projects/:id/inventory/scrap', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { item_id, qty_scrapped, reason, photo_url } = req.body;
    if (!item_id || !qty_scrapped || Number(qty_scrapped) <= 0 || !reason) {
      return res.status(400).json({ error: 'Item, positive quantity, and reason required' });
    }

    // Admin logs are auto-approved; Manager logs go to pending_admin; Employees go to pending_manager
    const initialStatus = req.user.role === 'admin' ? 'approved' :
                          req.user.role === 'manager' ? 'pending_admin' : 'pending_manager';

    const { rows } = await db.query(`
      INSERT INTO project_material_scrap 
        (project_id, item_id, qty_scrapped, reason, photo_url, status, logged_by, manager_user_id, admin_user_id, verified_at, admin_verified_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *
    `, [
      id, 
      item_id, 
      Number(qty_scrapped), 
      reason, 
      photo_url || '',
      initialStatus,
      req.user.id,
      req.user.role === 'manager' ? req.user.id : null,
      initialStatus === 'approved' ? req.user.id : null,
      req.user.role === 'manager' ? new Date() : null,
      initialStatus === 'approved' ? new Date() : null
    ]);

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Verify Scrap / Damage (Manager or Admin)
router.put('/projects/:id/inventory/scrap/:scrapId/verify', auth, adminOrManager, async (req, res) => {
  try {
    const { id, scrapId } = req.params;
    const { action, rejection_reason } = req.body; // 'manager_verify' | 'admin_approve' | 'reject'
    if (!['manager_verify', 'admin_approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'Action must be manager_verify, admin_approve, or reject' });
    }

    let queryText = '';
    let params = [];

    if (action === 'manager_verify') {
      if (req.user.role !== 'manager' && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Tier 1 Verification must be performed by a Manager or Admin' });
      }
      queryText = `
        UPDATE project_material_scrap
        SET status = 'pending_admin', manager_user_id = $1, verified_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, scrapId, id];
    } else if (action === 'admin_approve') {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required for final approval' });
      }
      queryText = `
        UPDATE project_material_scrap
        SET status = 'approved', admin_user_id = $1, admin_verified_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, scrapId, id];
    } else if (action === 'reject') {
      queryText = `
        UPDATE project_material_scrap
        SET status = 'rejected', rejection_reason = $1, manager_user_id = $2, verified_at = CURRENT_TIMESTAMP
        WHERE id = $3 AND project_id = $4
        RETURNING *
      `;
      params = [rejection_reason || 'Rejected by verifier', req.user.id, scrapId, id];
    }

    const { rows } = await db.query(queryText, params);
    if (rows.length === 0) return res.status(404).json({ error: 'Scrap record not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Resubmit Rejected Scrap
router.put('/projects/:id/inventory/scrap/:scrapId/resubmit', auth, async (req, res) => {
  try {
    const { id, scrapId } = req.params;
    const { qty_scrapped, reason, photo_url } = req.body;

    const { rows } = await db.query(`
      UPDATE project_material_scrap
      SET qty_scrapped = COALESCE($1, qty_scrapped),
          reason = COALESCE($2, reason),
          photo_url = COALESCE($3, photo_url),
          status = 'pending_manager',
          rejection_reason = ''
      WHERE id = $4 AND project_id = $5 AND logged_by = $6
      RETURNING *
    `, [qty_scrapped ? Number(qty_scrapped) : null, reason, photo_url, scrapId, id, req.user.id]);

    if (rows.length === 0) return res.status(404).json({ error: 'Scrap record not found or permission denied' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Physical Store Stock Audit Log Endpoint
router.post('/projects/:id/inventory/physical-audit', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { item_id, system_expected_qty, physical_counted_qty, notes } = req.body;
    if (!item_id || physical_counted_qty === undefined) {
      return res.status(400).json({ error: 'Item ID and physical count required' });
    }
    const expected = Number(system_expected_qty || 0);
    const counted = Number(physical_counted_qty);
    const discrepancy = counted - expected;

    const initialStatus = req.user.role === 'admin' ? 'verified' : 'pending';

    const { rows } = await db.query(`
      INSERT INTO project_physical_audits 
        (project_id, item_id, system_expected_qty, physical_counted_qty, discrepancy_qty, audited_by, notes, status, verified_by, verified_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *
    `, [
      id, 
      item_id, 
      expected, 
      counted, 
      discrepancy, 
      req.user.id, 
      notes || '',
      initialStatus,
      initialStatus === 'verified' ? req.user.id : null,
      initialStatus === 'verified' ? new Date() : null
    ]);

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Audit Verification Endpoint (Manager or Admin)
router.put('/projects/:id/inventory/audits/:auditId/verify', auth, adminOrManager, async (req, res) => {
  try {
    const { id, auditId } = req.params;
    const { action, rejection_reason } = req.body; // 'approve' | 'reject'
    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'Action must be approve or reject' });
    }

    let queryText = '';
    let params = [];

    if (action === 'approve') {
      queryText = `
        UPDATE project_physical_audits
        SET status = 'verified', verified_by = $1, verified_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, auditId, id];
    } else {
      queryText = `
        UPDATE project_physical_audits
        SET status = 'rejected', rejection_reason = $1, verified_by = $2, verified_at = CURRENT_TIMESTAMP
        WHERE id = $3 AND project_id = $4
        RETURNING *
      `;
      params = [rejection_reason || 'Rejected by verifier', req.user.id, auditId, id];
    }

    const { rows } = await db.query(queryText, params);
    if (rows.length === 0) return res.status(404).json({ error: 'Audit record not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── PROJECT DOCUMENTS ENDPOINTS ───────────────────────────────────────
router.get('/projects/:id/documents', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: allDocs } = await db.query(`
      SELECT d.*, u.name as uploader_name, m.name as manager_name, adm.name as admin_name
      FROM project_documents d
      LEFT JOIN users u ON d.uploaded_by = u.id
      LEFT JOIN users m ON d.manager_user_id = m.id
      LEFT JOIN users adm ON d.admin_user_id = adm.id
      WHERE d.project_id = $1 AND d.status != 'archived'
      ORDER BY d.created_at DESC
    `, [id]);

    const activeDocs = allDocs.filter(d => d.status === 'active');
    const pendingManagerDocs = allDocs.filter(d => d.status === 'pending_manager');
    const pendingAdminDocs = allDocs.filter(d => d.status === 'pending_admin');
    const myDocs = allDocs.filter(d => Number(d.uploaded_by) === Number(req.user.id));
    const draftDocs = allDocs.filter(d => d.status === 'draft' && (req.user.role === 'admin' || req.user.role === 'manager' || Number(d.uploaded_by) === Number(req.user.id)));

    res.json({ documents: activeDocs, pendingManagerDocs, pendingAdminDocs, myDocs, draftDocs, allDocs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/projects/:id/documents/upload', auth, upload.single('file'), async (req, res) => {
  try {
    const { id } = req.params;
    const { doc_type, title } = req.body;

    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const fileUrl = `/uploads/site_documents/${req.file.filename}`;
    const fileName = req.file.originalname;
    const fileSize = req.file.size;

    // Admin uploads are auto-active; Manager uploads go to pending_admin; Employees & all other roles go to draft
    const initialStatus = req.user.role === 'admin' ? 'active' :
                          req.user.role === 'manager' ? 'pending_admin' : 'draft';

    const { rows } = await db.query(`
      INSERT INTO project_documents 
        (project_id, doc_type, title, file_url, file_name, file_size, uploaded_by, status, manager_user_id, admin_user_id, verified_at, admin_verified_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *
    `, [
      id, 
      doc_type || 'general', 
      title || fileName, 
      fileUrl, 
      fileName, 
      fileSize, 
      req.user.id,
      initialStatus,
      req.user.role === 'manager' ? req.user.id : null,
      initialStatus === 'active' ? req.user.id : null,
      req.user.role === 'manager' ? new Date() : null,
      initialStatus === 'active' ? new Date() : null
    ]);

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Modify / Edit uploaded document (Title, Category, or replace file)
router.put('/projects/:id/documents/:docId', auth, upload.single('file'), async (req, res) => {
  try {
    const { id, docId } = req.params;
    const { doc_type, title } = req.body;

    const { rows: existingRows } = await db.query(
      'SELECT * FROM project_documents WHERE id = $1 AND project_id = $2 AND status != \'archived\'',
      [docId, id]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ error: 'Document not found' });
    }
    const doc = existingRows[0];

    const isUploader = doc.uploaded_by === req.user.id;
    const isAdminOrManager = req.user.role === 'admin' || req.user.role === 'manager';

    if (!isAdminOrManager && (!isUploader || !['draft', 'rejected', 'pending_manager'].includes(doc.status))) {
      return res.status(403).json({ error: 'Permission denied: You can only edit your own draft, rejected, or pending documents.' });
    }

    let fileUrl = doc.file_url;
    let fileName = doc.file_name;
    let fileSize = doc.file_size;

    if (req.file) {
      fileUrl = `/uploads/site_documents/${req.file.filename}`;
      fileName = req.file.originalname;
      fileSize = req.file.size;
    }

    const newTitle = (title !== undefined && title.trim()) ? title.trim() : doc.title;
    const newDocType = doc_type || doc.doc_type;

    const { rows: updatedRows } = await db.query(`
      UPDATE project_documents
      SET title = $1, doc_type = $2, file_url = $3, file_name = $4, file_size = $5
      WHERE id = $6 AND project_id = $7
      RETURNING *
    `, [newTitle, newDocType, fileUrl, fileName, fileSize, docId, id]);

    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Submit draft or rejected document for Level 1 Manager Verification
router.put('/projects/:id/documents/:docId/submit', auth, async (req, res) => {
  try {
    const { id, docId } = req.params;
    const { rows: existingRows } = await db.query(
      'SELECT * FROM project_documents WHERE id = $1 AND project_id = $2 AND status != \'archived\'',
      [docId, id]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ error: 'Document not found' });
    }
    const doc = existingRows[0];

    const isUploader = doc.uploaded_by === req.user.id;
    const isAdminOrManager = req.user.role === 'admin' || req.user.role === 'manager';

    if (!isUploader && !isAdminOrManager) {
      return res.status(403).json({ error: 'Permission denied: You can only submit your own documents.' });
    }

    if (!['draft', 'rejected'].includes(doc.status)) {
      return res.status(400).json({ error: `Cannot submit document with status '${doc.status}'` });
    }

    // Submit to Level 1 (pending_manager) and clear previous rejection
    const { rows: updatedRows } = await db.query(`
      UPDATE project_documents
      SET status = 'pending_manager', rejection_reason = '', verified_at = NULL, admin_verified_at = NULL
      WHERE id = $1 AND project_id = $2
      RETURNING *
    `, [docId, id]);

    // Notify Managers
    try {
      const { rows: managers } = await db.query(`
        SELECT id FROM users WHERE role IN ('manager', 'admin')
      `);
      for (const mgr of managers) {
        await createNotification(
          mgr.id,
          req.user.id,
          `${req.user.name} submitted document "${doc.title}" for Level 1 Manager Verification.`,
          null,
          null,
          Number(id)
        );
      }
    } catch (notifErr) {
      console.error('Notification error on doc submit:', notifErr);
    }

    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Document 2-Tier Verification Endpoint (Level 1: Manager -> Level 2: Admin)
router.put('/projects/:id/documents/:docId/verify', auth, adminOrManager, async (req, res) => {
  try {
    const { id, docId } = req.params;
    const { action, rejection_reason = '' } = req.body; // 'manager_verify' | 'admin_approve' | 'reject'
    if (!['manager_verify', 'admin_approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'Action must be manager_verify, admin_approve, or reject' });
    }

    const { rows: docRows } = await db.query(
      'SELECT * FROM project_documents WHERE id = $1 AND project_id = $2',
      [docId, id]
    );
    if (docRows.length === 0) return res.status(404).json({ error: 'Document not found' });
    const currentDoc = docRows[0];

    let queryText = '';
    let params = [];

    if (action === 'manager_verify') {
      // Level 1: Manager verification -> pass to pending_admin
      if (req.user.role !== 'manager' && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Level 1 Verification must be performed by a Manager or Admin' });
      }
      queryText = `
        UPDATE project_documents
        SET status = 'pending_admin', manager_user_id = $1, verified_at = CURRENT_TIMESTAMP, rejection_reason = ''
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, docId, id];

      // Notify Admin for Level 2 final sign-off
      try {
        const { rows: admins } = await db.query('SELECT id FROM users WHERE role = \'admin\'');
        for (const adm of admins) {
          await createNotification(
            adm.id,
            req.user.id,
            `Manager ${req.user.name} verified "${currentDoc.title}". Pending your Level 2 final approval.`,
            null,
            null,
            Number(id)
          );
        }
        if (currentDoc.uploaded_by && currentDoc.uploaded_by !== req.user.id) {
          await createNotification(
            currentDoc.uploaded_by,
            req.user.id,
            `Your document "${currentDoc.title}" passed Level 1 Manager Verification and is now pending final Admin approval.`,
            null,
            null,
            Number(id)
          );
        }
      } catch (notifErr) {
        console.error('Notification error on manager_verify:', notifErr);
      }

    } else if (action === 'admin_approve') {
      // Level 2: Admin final approval -> active in vault
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required for Level 2 final approval' });
      }
      queryText = `
        UPDATE project_documents
        SET status = 'active', admin_user_id = $1, admin_verified_at = CURRENT_TIMESTAMP, rejection_reason = ''
        WHERE id = $2 AND project_id = $3
        RETURNING *
      `;
      params = [req.user.id, docId, id];

      // Notify Uploader of final approval
      if (currentDoc.uploaded_by && currentDoc.uploaded_by !== req.user.id) {
        try {
          await createNotification(
            currentDoc.uploaded_by,
            req.user.id,
            `Congratulations! Your document "${currentDoc.title}" received final Admin approval and is now verified in the vault.`,
            null,
            null,
            Number(id)
          );
        } catch (notifErr) {
          console.error('Notification error on admin_approve:', notifErr);
        }
      }

    } else if (action === 'reject') {
      const reason = (rejection_reason && rejection_reason.trim()) ? rejection_reason.trim() : 'Document requires changes';
      if (req.user.role === 'admin') {
        queryText = `
          UPDATE project_documents
          SET status = 'rejected', admin_user_id = $1, admin_verified_at = CURRENT_TIMESTAMP, rejection_reason = $4
          WHERE id = $2 AND project_id = $3
          RETURNING *
        `;
        params = [req.user.id, docId, id, reason];
      } else {
        queryText = `
          UPDATE project_documents
          SET status = 'rejected', manager_user_id = $1, verified_at = CURRENT_TIMESTAMP, rejection_reason = $4
          WHERE id = $2 AND project_id = $3
          RETURNING *
        `;
        params = [req.user.id, docId, id, reason];
      }

      // Notify Uploader of rejection
      if (currentDoc.uploaded_by && currentDoc.uploaded_by !== req.user.id) {
        try {
          await createNotification(
            currentDoc.uploaded_by,
            req.user.id,
            `Your document "${currentDoc.title}" was rejected: "${reason}". Please modify and resubmit.`,
            null,
            null,
            Number(id)
          );
        } catch (notifErr) {
          console.error('Notification error on reject:', notifErr);
        }
      }
    }

    const { rows } = await db.query(queryText, params);
    if (rows.length === 0) return res.status(404).json({ error: 'Document not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/projects/:id/documents/:docId', auth, async (req, res) => {
  try {
    const { id, docId } = req.params;
    const { rows: existingRows } = await db.query(
      'SELECT * FROM project_documents WHERE id = $1 AND project_id = $2',
      [docId, id]
    );
    if (existingRows.length === 0) {
      return res.status(404).json({ error: 'Document not found' });
    }
    const doc = existingRows[0];
    const isUploader = doc.uploaded_by === req.user.id;
    const isAdminOrManager = req.user.role === 'admin' || req.user.role === 'manager';

    if (!isAdminOrManager && (!isUploader || doc.status !== 'draft')) {
      return res.status(403).json({ error: 'Permission denied: You can only delete your own draft documents.' });
    }

    if (doc.status === 'draft') {
      await db.query('DELETE FROM project_documents WHERE id = $1 AND project_id = $2', [docId, id]);
    } else {
      await db.query(`UPDATE project_documents SET status = 'archived' WHERE id = $1 AND project_id = $2`, [docId, id]);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── REPEATED TASKS & PERIODIC REVIEWS ─────────────────────────

// List repeated tasks
router.get('/repeated-tasks', auth, async (req, res) => {
  try {
    const isAdminOrMgr = req.user.role === 'admin' || req.user.role === 'manager';
    let query = `
      SELECT rt.*,
             u.name as creator_name,
             p.name as project_name,
             COALESCE(
               (SELECT json_agg(json_build_object(
                 'user_id', rtm.user_id,
                 'name', mu.name,
                 'email', mu.email,
                 'role', mu.role,
                 'avatar_url', mu.avatar_url,
                 'role_in_task', rtm.role_in_task
               ))
               FROM repeated_task_members rtm
               JOIN users mu ON rtm.user_id = mu.id
               WHERE rtm.task_id = rt.id),
               '[]'::json
             ) as members,
             (SELECT COUNT(*) FROM repeated_task_reviews WHERE task_id = rt.id)::int as review_count,
             (SELECT json_build_object(
                 'id', rtr.id,
                 'review_date', rtr.review_date,
                 'discussion_notes', rtr.discussion_notes,
                 'action_items', rtr.action_items,
                 'status_outcome', rtr.status_outcome,
                 'logged_by_name', ru.name,
                 'created_at', rtr.created_at
               )
               FROM repeated_task_reviews rtr
               JOIN users ru ON rtr.logged_by = ru.id
               WHERE rtr.task_id = rt.id
               ORDER BY rtr.review_date DESC, rtr.created_at DESC
               LIMIT 1
             ) as latest_review
      FROM repeated_tasks rt
      LEFT JOIN users u ON rt.creator_id = u.id
      LEFT JOIN projects p ON rt.project_id = p.id
    `;

    // Only admin sees all tasks; all other users only see tasks they are assigned to or created
    let params = [];
    if (req.user.role !== 'admin') {
      query += ` WHERE rt.creator_id = $1 OR EXISTS (SELECT 1 FROM repeated_task_members WHERE task_id = rt.id AND user_id = $1) `;
      params.push(req.user.id);
    }

    query += ` ORDER BY rt.id ASC `;
    const { rows } = await db.query(query, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create repeated task
router.post('/repeated-tasks', auth, adminOrManager, async (req, res) => {
  try {
    const {
      title,
      description,
      frequency,
      meeting_day,
      meeting_time,
      category,
      priority,
      status,
      project_id,
      member_ids
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Title is required' });
    }

    const { rows: [task] } = await db.query(`
      INSERT INTO repeated_tasks
        (title, description, frequency, meeting_day, meeting_time, category, priority, status, project_id, creator_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
    `, [
      title.trim(),
      description || '',
      frequency || 'weekly',
      meeting_day || 'Monday',
      meeting_time || '10:00 AM',
      category || 'General',
      priority || 'medium',
      status || 'active',
      project_id ? Number(project_id) : null,
      req.user.id
    ]);

    // Insert assigned members if provided
    if (Array.isArray(member_ids) && member_ids.length > 0) {
      for (const userId of member_ids) {
        if (userId) {
          await db.query(`
            INSERT INTO repeated_task_members (task_id, user_id, role_in_task)
            VALUES ($1, $2, 'reviewer')
            ON CONFLICT (task_id, user_id) DO NOTHING
          `, [task.id, Number(userId)]);

          // Send notification to assigned member
          if (Number(userId) !== req.user.id) {
            await createNotification(
              Number(userId),
              req.user.id,
              `${req.user.name} added you to repeated task "${task.title}" (${task.frequency} review)`
            );
          }
        }
      }
    }

    res.status(201).json(task);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get single repeated task with full members & reviews history
router.get('/repeated-tasks/:id', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: [task] } = await db.query(`
      SELECT rt.*,
             u.name as creator_name,
             p.name as project_name
      FROM repeated_tasks rt
      LEFT JOIN users u ON rt.creator_id = u.id
      LEFT JOIN projects p ON rt.project_id = p.id
      WHERE rt.id = $1
    `, [id]);

    if (!task) return res.status(404).json({ error: 'Repeated task not found' });

    const { rows: members } = await db.query(`
      SELECT rtm.*, u.name, u.email, u.role, u.department, u.avatar_url
      FROM repeated_task_members rtm
      JOIN users u ON rtm.user_id = u.id
      WHERE rtm.task_id = $1
      ORDER BY u.name ASC
    `, [id]);

    const { rows: reviews } = await db.query(`
      SELECT rtr.*, u.name as logged_by_name, u.role as logged_by_role, u.avatar_url as logged_by_avatar
      FROM repeated_task_reviews rtr
      JOIN users u ON rtr.logged_by = u.id
      WHERE rtr.task_id = $1
      ORDER BY rtr.review_date DESC, rtr.created_at DESC
    `, [id]);

    // Check authorization: Admin or assigned members/creator only
    if (req.user.role !== 'admin') {
      const isMember = members.some(m => Number(m.user_id) === Number(req.user.id)) || Number(task.creator_id) === Number(req.user.id);
      if (!isMember) {
        return res.status(403).json({ error: 'Access denied: You are not assigned to this repeated task' });
      }
    }

    res.json({ ...task, members, reviews });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update repeated task
router.put('/repeated-tasks/:id', auth, adminOrManager, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      title,
      description,
      frequency,
      meeting_day,
      meeting_time,
      category,
      priority,
      status,
      project_id,
      member_ids
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Title is required' });
    }

    const { rows: [task] } = await db.query(`
      UPDATE repeated_tasks
      SET title = $1, description = $2, frequency = $3, meeting_day = $4,
          meeting_time = $5, category = $6, priority = $7, status = $8,
          project_id = $9, updated_at = CURRENT_TIMESTAMP
      WHERE id = $10
      RETURNING *
    `, [
      title.trim(),
      description || '',
      frequency || 'weekly',
      meeting_day || 'Monday',
      meeting_time || '10:00 AM',
      category || 'General',
      priority || 'medium',
      status || 'active',
      project_id ? Number(project_id) : null,
      id
    ]);

    if (!task) return res.status(404).json({ error: 'Repeated task not found' });

    // Update members if passed
    if (Array.isArray(member_ids)) {
      await db.query(`DELETE FROM repeated_task_members WHERE task_id = $1`, [id]);
      for (const userId of member_ids) {
        if (userId) {
          await db.query(`
            INSERT INTO repeated_task_members (task_id, user_id, role_in_task)
            VALUES ($1, $2, 'reviewer')
            ON CONFLICT (task_id, user_id) DO NOTHING
          `, [id, Number(userId)]);
        }
      }
    }

    res.json(task);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete repeated task
router.delete('/repeated-tasks/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    await db.query(`DELETE FROM repeated_tasks WHERE id = $1`, [id]);
    res.json({ success: true, message: 'Repeated task deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Log a meeting discussion / review for a repeated task
router.post('/repeated-tasks/:id/reviews', auth, async (req, res) => {
  try {
    const { id } = req.params;
    const { discussion_notes, action_items, status_outcome, review_date } = req.body;

    if (!discussion_notes || !discussion_notes.trim()) {
      return res.status(400).json({ error: 'Discussion notes are required' });
    }

    const { rows: [task] } = await db.query(`SELECT * FROM repeated_tasks WHERE id = $1`, [id]);
    if (!task) return res.status(404).json({ error: 'Repeated task not found' });

    const { rows: [review] } = await db.query(`
      INSERT INTO repeated_task_reviews
        (task_id, logged_by, review_date, discussion_notes, action_items, status_outcome)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [
      id,
      req.user.id,
      review_date || new Date().toISOString().split('T')[0],
      discussion_notes.trim(),
      action_items || '',
      status_outcome || 'on_track'
    ]);

    // Send notifications to all task members
    const { rows: members } = await db.query(
      `SELECT user_id FROM repeated_task_members WHERE task_id = $1`,
      [id]
    );

    for (const m of members) {
      if (m.user_id !== req.user.id) {
        await createNotification(
          m.user_id,
          req.user.id,
          `${req.user.name} logged a review for repeated task "${task.title}" (${review.status_outcome.replace('_', ' ')})`
        );
      }
    }

    res.status(201).json(review);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── SALES PIPELINE MODULE ─────────────────────────────────────
const ORDER_STAGES_LIST = ['suspect', 'prospect', 'presentation', 'demo', 'spec_tender', 'enquiry', 'quotation', 'design_optimisation', 'negotiation', 'pending_order_receipts'];
const BILLING_STAGES_LIST = ['proforma_invoice', 'tax_invoice', 'billing_approved', 'payment_pending'];
const COLLECTION_STAGES_LIST = ['payment_due', 'followup', 'partially_collected', 'fully_collected'];

const STAGE_ORDER = [
  ...ORDER_STAGES_LIST,
  ...BILLING_STAGES_LIST,
  ...COLLECTION_STAGES_LIST
];

const STAGE_PROBABILITIES = {
  suspect: 10,
  prospect: 20,
  presentation: 30,
  demo: 40,
  spec_tender: 50,
  enquiry: 60,
  quotation: 70,
  design_optimisation: 80,
  negotiation: 90,
  pending_order_receipts: 95,

  proforma_invoice: 25,
  tax_invoice: 50,
  billing_approved: 75,
  payment_pending: 100,

  payment_due: 25,
  followup: 50,
  partially_collected: 75,
  fully_collected: 100
};

const salesAccessOnly = async (req, res, next) => {
  try {
    if (['admin', 'sales_manager', 'sales_executive'].includes(req.user.role)) return next();
    const { rows } = await db.query('SELECT can_access_sales FROM users WHERE id = $1', [req.user.id]);
    if (rows[0]?.can_access_sales) return next();
    return res.status(403).json({ error: 'Sales access required' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

const salesWriteOnly = async (req, res, next) => {
  try {
    if (['admin', 'sales_manager', 'sales_executive'].includes(req.user.role)) return next();
    return res.status(403).json({ error: 'You have read-only access to Sales. Modifying sales data is restricted to sales personnel.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// ── Lakshya (Sales Goals) Endpoints ──
router.get('/sales/goals', auth, salesAccessOnly, async (req, res) => {
  try {
    const { lakshya_type } = req.query;
    let queryText = `
      SELECT g.*, u.name as creator_name, au.name as assigned_user_name,
        (SELECT COUNT(*) FROM sales_leads WHERE goal_id = g.id) as total_leads,
        (SELECT COALESCE(SUM(lead_value), 0) FROM sales_leads WHERE goal_id = g.id) as current_value,
        (SELECT COUNT(*) FROM sales_leads WHERE goal_id = g.id AND current_stage IN ('order', 'billing')) as won_leads
      FROM sales_goals g
      LEFT JOIN users u ON g.creator_id = u.id
      LEFT JOIN users au ON g.assigned_user_id = au.id
    `;
    const params = [];
    if (lakshya_type) {
      params.push(lakshya_type);
      queryText += ` WHERE g.lakshya_type = $1 `;
    }
    queryText += ` ORDER BY g.created_at DESC `;
    const { rows } = await db.query(queryText, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sales/goals', auth, salesWriteOnly, async (req, res) => {
  try {
    if (!['admin', 'sales_manager'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Only Admin or Sales Manager can create goals' });
    }
    const {
      name, description, target_value, target_leads, period_type, period_start, period_end,
      lakshya_type, goal_scope, assigned_user_id, project_name, product_category, region,
      priority, target_order_value_min, specifications
    } = req.body;
    if (!name) return res.status(400).json({ error: 'Goal name is required' });

    const { rows } = await db.query(`
      INSERT INTO sales_goals (
        name, description, target_value, target_leads, period_type, period_start, period_end,
        creator_id, lakshya_type, goal_scope, assigned_user_id, project_name, product_category,
        region, priority, target_order_value_min, specifications
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      RETURNING *
    `, [
      name, description || '', target_value || 0, target_leads || 0, period_type || 'monthly',
      period_start || null, period_end || null, req.user.id, lakshya_type || 'order',
      goal_scope || 'company', assigned_user_id ? parseInt(assigned_user_id, 10) : null,
      project_name || '', product_category || 'general', region || '', priority || 'medium',
      target_order_value_min || 0, specifications || ''
    ]);

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/sales/goals/:id', auth, salesWriteOnly, async (req, res) => {
  try {
    if (!['admin', 'sales_manager'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Only Admin or Sales Manager can edit goals' });
    }
    const { id } = req.params;
    const {
      name, description, target_value, target_leads, period_type, period_start, period_end,
      status, lakshya_type, goal_scope, assigned_user_id, project_name, product_category,
      region, priority, target_order_value_min, specifications
    } = req.body;

    const { rows } = await db.query(`
      UPDATE sales_goals
      SET name = COALESCE($1, name),
          description = COALESCE($2, description),
          target_value = COALESCE($3, target_value),
          target_leads = COALESCE($4, target_leads),
          period_type = COALESCE($5, period_type),
          period_start = COALESCE($6, period_start),
          period_end = COALESCE($7, period_end),
          status = COALESCE($8, status),
          lakshya_type = COALESCE($9, lakshya_type),
          goal_scope = COALESCE($10, goal_scope),
          assigned_user_id = $11,
          project_name = COALESCE($12, project_name),
          product_category = COALESCE($13, product_category),
          region = COALESCE($14, region),
          priority = COALESCE($15, priority),
          target_order_value_min = COALESCE($16, target_order_value_min),
          specifications = COALESCE($17, specifications),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $18
      RETURNING *
    `, [
      name, description, target_value, target_leads, period_type, period_start, period_end,
      status, lakshya_type, goal_scope, assigned_user_id ? parseInt(assigned_user_id, 10) : null,
      project_name, product_category, region, priority, target_order_value_min, specifications, id
    ]);

    if (!rows[0]) return res.status(404).json({ error: 'Goal not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/sales/goals/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    await db.query('DELETE FROM sales_goals WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Sales Targets Endpoints ──
router.get('/sales/targets', auth, salesAccessOnly, async (req, res) => {
  try {
    const { assignee_id, product_line, period_type, period_start, lakshya_type } = req.query;
    let queryText = `
      SELECT t.*, u.name as assignee_name, c.name as creator_name
      FROM sales_targets t
      LEFT JOIN users u ON t.assignee_id = u.id
      LEFT JOIN users c ON t.created_by = c.id
      WHERE 1=1
    `;
    const params = [];
    if (lakshya_type) {
      params.push(lakshya_type);
      queryText += ` AND t.lakshya_type = $${params.length} `;
    } else {
      params.push('order');
      queryText += ` AND t.lakshya_type = $${params.length} `;
    }
    if (assignee_id) {
      params.push(assignee_id);
      queryText += ` AND t.assignee_id = $${params.length} `;
    }
    if (product_line) {
      params.push(product_line);
      queryText += ` AND t.product_line = $${params.length} `;
    }
    if (period_type) {
      params.push(period_type);
      queryText += ` AND t.period_type = $${params.length} `;
    }
    if (period_start) {
      params.push(period_start);
      queryText += ` AND t.period_start = $${params.length} `;
    }
    queryText += ` ORDER BY t.period_start DESC, t.stage ASC `;

    const { rows } = await db.query(queryText, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sales/targets/upsert', auth, salesWriteOnly, async (req, res) => {
  try {
    if (!['admin', 'sales_manager'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Only Admin or Sales Manager can set targets' });
    }
    const { targets } = req.body; // Array of target objects
    if (!Array.isArray(targets) || targets.length === 0) {
      return res.status(400).json({ error: 'Targets array is required' });
    }

    const saved = [];
    for (const item of targets) {
      const {
        assignee_id, product_line, product_line_other, stage,
        period_type, period_label, period_start, period_end,
        target_count, target_value, lakshya_type
      } = item;

      if (!assignee_id || !product_line || !stage || !period_type || !period_start) {
        continue;
      }

      const lType = lakshya_type || 'order';

      const { rows } = await db.query(`
        INSERT INTO sales_targets (
          assignee_id, product_line, product_line_other, stage,
          period_type, period_label, period_start, period_end,
          target_count, target_value, created_by, lakshya_type
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT (assignee_id, product_line, stage, period_type, period_start, lakshya_type)
        DO UPDATE SET
          target_count = EXCLUDED.target_count,
          target_value = EXCLUDED.target_value,
          product_line_other = EXCLUDED.product_line_other,
          period_label = EXCLUDED.period_label,
          period_end = EXCLUDED.period_end,
          updated_at = CURRENT_TIMESTAMP
        RETURNING *
      `, [
        assignee_id, product_line, product_line_other || '', stage,
        period_type, period_label || '', period_start, period_end || period_start,
        target_count || 0, target_value || 0, req.user.id, lType
      ]);

      if (rows[0]) saved.push(rows[0]);
    }

    res.json({ success: true, count: saved.length, targets: saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/sales/targets/progress', auth, salesAccessOnly, async (req, res) => {
  try {
    const { period_type, period_start, assignee_id, lakshya_type } = req.query;
    if (!period_type || !period_start) {
      return res.status(400).json({ error: 'period_type and period_start are required' });
    }

    const lType = lakshya_type || 'order';
    let whereClause = ` WHERE st.period_type = $1 AND st.period_start = $2 AND st.lakshya_type = $3 `;
    const params = [period_type, period_start, lType];

    if (assignee_id) {
      params.push(assignee_id);
      whereClause += ` AND st.assignee_id = $4 `;
    }

    const { rows } = await db.query(`
      SELECT 
        st.id, st.assignee_id, u.name as assignee_name, st.lakshya_type,
        st.product_line, st.product_line_other, st.stage,
        st.period_type, st.period_label, st.period_start, st.period_end,
        st.target_count, st.target_value,
        GREATEST(st.actual_count, COUNT(l.id)) as actual_count,
        COALESCE(SUM(l.lead_value), 0) as actual_value
      FROM sales_targets st
      LEFT JOIN users u ON st.assignee_id = u.id
      LEFT JOIN sales_leads l ON l.assignee_id = st.assignee_id
        AND (
          l.product_category = st.product_line 
          OR (st.product_line = 'other' AND l.product_category = 'other')
        )
        AND l.current_stage = st.stage
        AND l.created_at >= st.period_start::date
        AND l.created_at <= (st.period_end::date + INTERVAL '1 day')
      ${whereClause}
      GROUP BY st.id, u.name
      ORDER BY u.name ASC, st.product_line ASC, st.stage ASC
    `, params);

    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update target actual count directly by salesperson
router.put('/sales/targets/:id/actual', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { actual_count } = req.body;
    const countVal = Math.max(0, parseInt(actual_count, 10) || 0);

    const { rows } = await db.query(`
      UPDATE sales_targets
      SET actual_count = $1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING *
    `, [countVal, id]);

    if (!rows[0]) return res.status(404).json({ error: 'Target not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Quota Endpoint ──
router.get('/sales/leads/quota', auth, salesAccessOnly, async (req, res) => {
  try {
    if (['admin', 'sales_manager'].includes(req.user.role)) {
      return res.json({ role: req.user.role, isRestricted: false });
    }
    const { rows: weekRows } = await db.query(`
      SELECT COUNT(*) as count FROM sales_leads
      WHERE creator_id = $1 AND created_at >= DATE_TRUNC('week', CURRENT_TIMESTAMP)
    `, [req.user.id]);
    const { rows: monthRows } = await db.query(`
      SELECT COUNT(*) as count FROM sales_leads
      WHERE creator_id = $1 AND created_at >= DATE_TRUNC('month', CURRENT_TIMESTAMP)
    `, [req.user.id]);

    const weekCount = parseInt(weekRows[0]?.count || '0', 10);
    const monthCount = parseInt(monthRows[0]?.count || '0', 10);

    res.json({
      role: req.user.role,
      isRestricted: true,
      weekCount,
      weekLimit: 2,
      monthCount,
      monthLimit: 8,
      canCreate: weekCount < 2 && monthCount < 8
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Helper: build IST date-range condition for any timestamp column
const buildSalesIstDateCondition = (tsCol, dateFilter, startDate, endDate, params, addParam) => {
  const istDate = `((${tsCol} AT TIME ZONE CURRENT_SETTING('TimeZone')) AT TIME ZONE 'Asia/Kolkata')::date`;
  const istToday = `(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date`;
  const df = (dateFilter || '').toLowerCase();
  if (df === 'today') return `${istDate} = ${istToday}`;
  if (df === 'yesterday') return `${istDate} = (${istToday} - INTERVAL '1 day')::date`;
  if (df === 'week') return `${istDate} >= (${istToday} - INTERVAL '6 days')::date AND ${istDate} <= ${istToday}`;
  if (df === 'month') return `${istDate} >= DATE_TRUNC('month', ${istToday})::date AND ${istDate} <= ${istToday}`;
  if (df === 'custom') {
    const parts = [];
    if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      parts.push(`${istDate} >= ${addParam(startDate)}::date`);
    }
    if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      parts.push(`${istDate} <= ${addParam(endDate)}::date`);
    }
    return parts.length > 0 ? parts.join(' AND ') : null;
  }
  return null;
};

// ── Sales Updates / Activity Feed Endpoint (Read-only, IST-accurate) ──
router.get('/sales/updates', auth, salesAccessOnly, async (req, res) => {
  try {
    const {
      category, date_filter, start_date, end_date,
      updated_by, search, limit
    } = req.query;

    const params = [];
    const addParam = (val) => {
      params.push(val);
      return `$${params.length}`;
    };

    const leadConditions = ['1=1'];
    if (req.user.role === 'sales_executive') {
      const uidP = addParam(req.user.id);
      leadConditions.push(`(l.assignee_id = ${uidP} OR l.creator_id = ${uidP})`);
    }
    if (category) {
      if (category === 'order_lakshya' || category === 'lakshya') {
        leadConditions.push(`(l.category = 'lakshya' OR l.category = 'order_lakshya')`);
      } else {
        leadConditions.push(`l.category = ${addParam(category)}`);
      }
    }
    if (search && search.trim()) {
      const sP = addParam(`%${search.toLowerCase().trim()}%`);
      leadConditions.push(`(LOWER(l.title) LIKE ${sP} OR LOWER(COALESCE(l.city, '')) LIKE ${sP} OR LOWER(COALESCE(l.consultant_name, '')) LIKE ${sP})`);
    }

    const outerConditions = ['1=1'];
    const dateCond = buildSalesIstDateCondition('ev.event_at', date_filter, start_date, end_date, params, addParam);
    if (dateCond) outerConditions.push(dateCond);

    if (updated_by) {
      const ubId = parseInt(updated_by, 10);
      if (Number.isFinite(ubId)) {
        outerConditions.push(`ev.actor_id = ${addParam(ubId)}`);
      }
    }

    const maxLimit = Math.min(500, Math.max(10, parseInt(limit, 10) || 150));
    const limitP = addParam(maxLimit);

    const sql = `
      WITH filtered_leads AS (
        SELECT l.id, l.title, l.category, l.current_stage, l.assignee_id, l.creator_id, l.created_at
        FROM sales_leads l
        WHERE ${leadConditions.join(' AND ')}
      ),
      events AS (
        SELECT
          'stage-' || sh.id AS event_id,
          'stage_change' AS event_type,
          sh.id AS target_id,
          fl.id AS lead_id,
          fl.title AS lead_title,
          fl.category,
          fl.current_stage,
          sh.changed_by AS actor_id,
          sh.from_stage,
          sh.to_stage,
          COALESCE(sh.notes, '') AS detail,
          sh.created_at AS event_at
        FROM sales_stage_history sh
        JOIN filtered_leads fl ON fl.id = sh.lead_id
        WHERE NOT (sh.from_stage IS NULL AND LOWER(TRIM(COALESCE(sh.notes, ''))) = 'lead created')

        UNION ALL

        SELECT
          'log-' || dl.id AS event_id,
          'daily_log' AS event_type,
          dl.id AS target_id,
          fl.id AS lead_id,
          fl.title AS lead_title,
          fl.category,
          fl.current_stage,
          dl.user_id AS actor_id,
          NULL::text AS from_stage,
          NULL::text AS to_stage,
          COALESCE(dl.content, '') AS detail,
          COALESCE(dl.updated_at, dl.created_at) AS event_at
        FROM sales_daily_logs dl
        JOIN filtered_leads fl ON fl.id = dl.lead_id

        UNION ALL

        SELECT
          'logc-' || dlc.id AS event_id,
          'log_comment' AS event_type,
          dl.id AS target_id,
          fl.id AS lead_id,
          fl.title AS lead_title,
          fl.category,
          fl.current_stage,
          dlc.user_id AS actor_id,
          NULL::text AS from_stage,
          NULL::text AS to_stage,
          COALESCE(dlc.comment_text, '') AS detail,
          dlc.created_at AS event_at
        FROM sales_daily_log_comments dlc
        JOIN sales_daily_logs dl ON dl.id = dlc.log_id
        JOIN filtered_leads fl ON fl.id = dl.lead_id

        UNION ALL

        SELECT
          'act-' || a.id AS event_id,
          'activity' AS event_type,
          a.id AS target_id,
          fl.id AS lead_id,
          fl.title AS lead_title,
          fl.category,
          fl.current_stage,
          a.logged_by AS actor_id,
          a.activity_type AS from_stage,
          a.stage_at_time AS to_stage,
          TRIM(CASE WHEN COALESCE(a.title, '') != '' THEN a.title || ' — ' ELSE '' END || COALESCE(a.description, '')) AS detail,
          a.created_at AS event_at
        FROM sales_lead_activities a
        JOIN filtered_leads fl ON fl.id = a.lead_id

        UNION ALL

        SELECT
          'prob-' || pr.id AS event_id,
          'problem' AS event_type,
          pr.id AS target_id,
          fl.id AS lead_id,
          fl.title AS lead_title,
          fl.category,
          fl.current_stage,
          pr.user_id AS actor_id,
          pr.issue_type AS from_stage,
          pr.status AS to_stage,
          TRIM(CASE WHEN COALESCE(pr.title, '') != '' THEN pr.title || ' — ' ELSE '' END || COALESCE(pr.description, '')) AS detail,
          COALESCE(pr.updated_at, pr.created_at) AS event_at
        FROM sales_lead_problems pr
        JOIN filtered_leads fl ON fl.id = pr.lead_id

        UNION ALL

        SELECT
          'probr-' || prr.id AS event_id,
          'problem_reply' AS event_type,
          pr.id AS target_id,
          fl.id AS lead_id,
          fl.title AS lead_title,
          fl.category,
          fl.current_stage,
          prr.user_id AS actor_id,
          NULL::text AS from_stage,
          NULL::text AS to_stage,
          COALESCE(prr.reply_text, '') AS detail,
          prr.created_at AS event_at
        FROM sales_lead_problem_replies prr
        JOIN sales_lead_problems pr ON pr.id = prr.problem_id
        JOIN filtered_leads fl ON fl.id = pr.lead_id

        UNION ALL

        SELECT
          'lead-' || fl.id AS event_id,
          'lead_created' AS event_type,
          fl.id AS target_id,
          fl.id AS lead_id,
          fl.title AS lead_title,
          fl.category,
          fl.current_stage,
          fl.creator_id AS actor_id,
          NULL::text AS from_stage,
          fl.current_stage AS to_stage,
          'Lead created' AS detail,
          fl.created_at AS event_at
        FROM filtered_leads fl
      )
      SELECT
        ev.event_id, ev.event_type, ev.target_id, ev.lead_id, ev.lead_title, ev.category, ev.current_stage,
        ev.actor_id, u.name AS actor_name, u.role AS actor_role,
        ev.from_stage, ev.to_stage, ev.detail, ev.event_at
      FROM events ev
      LEFT JOIN users u ON u.id = ev.actor_id
      WHERE ${outerConditions.join(' AND ')}
      ORDER BY ev.event_at DESC
      LIMIT ${limitP}
    `;

    const { rows } = await db.query(sql, params);
    res.json({ updates: rows, count: rows.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Sales Leads CRUD ──
router.get('/sales/leads', auth, salesAccessOnly, async (req, res) => {
  try {
    const {
      stage, category, goal_id, assignee_id, region, lead_source, industry,
      priority, month, search, product_category,
      date_filter, start_date, end_date, updated_by
    } = req.query;

    let conditions = ['1=1'];
    let params = [];
    let paramIdx = 1;

    // Scope restriction: sales_executive can only see own or assigned leads unless admin/sales_manager
    if (req.user.role === 'sales_executive') {
      conditions.push(`(l.assignee_id = $${paramIdx} OR l.creator_id = $${paramIdx})`);
      params.push(req.user.id);
      paramIdx++;
    } else if (assignee_id) {
      conditions.push(`l.assignee_id = $${paramIdx}`);
      params.push(assignee_id);
      paramIdx++;
    }

    if (stage) {
      conditions.push(`l.current_stage = $${paramIdx}`);
      params.push(stage);
      paramIdx++;
    }

    if (category) {
      if (category === 'order_lakshya' || category === 'lakshya') {
        conditions.push(`(l.category = 'lakshya' OR l.category = 'order_lakshya')`);
      } else {
        conditions.push(`l.category = $${paramIdx}`);
        params.push(category);
        paramIdx++;
      }
    }

    if (goal_id) {
      conditions.push(`l.goal_id = $${paramIdx}`);
      params.push(goal_id);
      paramIdx++;
    }

    if (region) {
      conditions.push(`l.region = $${paramIdx}`);
      params.push(region);
      paramIdx++;
    }

    if (lead_source) {
      conditions.push(`l.lead_source = $${paramIdx}`);
      params.push(lead_source);
      paramIdx++;
    }

    if (industry) {
      conditions.push(`l.industry = $${paramIdx}`);
      params.push(industry);
      paramIdx++;
    }

    if (priority) {
      const lowerP = priority.toLowerCase();
      if (lowerP === 'active') {
        conditions.push(`(LOWER(COALESCE(l.priority, '')) = 'active' OR LOWER(COALESCE(l.priority, '')) = 'medium' OR LOWER(COALESCE(l.priority, '')) = 'low')`);
      } else if (lowerP === 'highly_active') {
        conditions.push(`(LOWER(COALESCE(l.priority, '')) = 'highly_active' OR LOWER(COALESCE(l.priority, '')) = 'high')`);
      } else if (lowerP === 'lost') {
        conditions.push(`(LOWER(COALESCE(l.priority, '')) = 'lost')`);
      } else {
        conditions.push(`LOWER(COALESCE(l.priority, '')) = $${paramIdx}`);
        params.push(lowerP);
        paramIdx++;
      }
    }

    if (product_category) {
      conditions.push(`(LOWER(COALESCE(l.product_category, '')) = $${paramIdx} OR LOWER(COALESCE(l.product_category_other, '')) = $${paramIdx})`);
      params.push(product_category.toLowerCase());
      paramIdx++;
    }

    if (month) {
      conditions.push(`l.enquiry_month = $${paramIdx}`);
      params.push(month);
      paramIdx++;
    }

    if (search) {
      conditions.push(`(LOWER(l.title) LIKE $${paramIdx} OR LOWER(l.city) LIKE $${paramIdx} OR LOWER(l.consultant_name) LIKE $${paramIdx})`);
      params.push(`%${search.toLowerCase().trim()}%`);
      paramIdx++;
    }

    const hasEffectiveDateFilter =
      (date_filter && ['today', 'yesterday', 'week', 'month'].includes(date_filter.toLowerCase())) ||
      (date_filter && date_filter.toLowerCase() === 'custom' && ((start_date && /^\d{4}-\d{2}-\d{2}$/.test(start_date)) || (end_date && /^\d{4}-\d{2}-\d{2}$/.test(end_date))));
    const hasUpdatedBy = updated_by && Number.isFinite(parseInt(updated_by, 10));
    if (hasEffectiveDateFilter || hasUpdatedBy) {
      const addP = (v) => {
        params.push(v);
        return `$${paramIdx++}`;
      };
      const ubParam = hasUpdatedBy ? addP(parseInt(updated_by, 10)) : null;
      const makeMatch = (tsCol, actorCol) => {
        const parts = [];
        if (hasEffectiveDateFilter) {
          const dc = buildSalesIstDateCondition(tsCol, date_filter, start_date, end_date, params, addP);
          if (dc) parts.push(dc);
        }
        if (ubParam) parts.push(`${actorCol} = ${ubParam}`);
        return parts.length > 0 ? `(${parts.join(' AND ')})` : null;
      };
      const existsCond = (sqlPrefix, cond) => (cond ? `${sqlPrefix} ${cond})` : null);

      const orParts = [
        existsCond('EXISTS (SELECT 1 FROM sales_stage_history sh WHERE sh.lead_id = l.id AND', makeMatch('sh.created_at', 'sh.changed_by')),
        existsCond('EXISTS (SELECT 1 FROM sales_daily_logs dl WHERE dl.lead_id = l.id AND', makeMatch('COALESCE(dl.updated_at, dl.created_at)', 'dl.user_id')),
        existsCond('EXISTS (SELECT 1 FROM sales_daily_log_comments dlc JOIN sales_daily_logs dl ON dl.id = dlc.log_id WHERE dl.lead_id = l.id AND', makeMatch('dlc.created_at', 'dlc.user_id')),
        existsCond('EXISTS (SELECT 1 FROM sales_lead_activities a WHERE a.lead_id = l.id AND', makeMatch('a.created_at', 'a.logged_by')),
        existsCond('EXISTS (SELECT 1 FROM sales_lead_problems pr WHERE pr.lead_id = l.id AND', makeMatch('COALESCE(pr.updated_at, pr.created_at)', 'pr.user_id')),
        existsCond('EXISTS (SELECT 1 FROM sales_lead_problem_replies prr JOIN sales_lead_problems pr ON pr.id = prr.problem_id WHERE pr.lead_id = l.id AND', makeMatch('prr.created_at', 'prr.user_id')),
        makeMatch('l.created_at', 'l.creator_id'),
        ubParam ? makeMatch('l.stage_updated_at', 'l.stage_updated_by') : (hasEffectiveDateFilter ? makeMatch('l.updated_at', 'l.creator_id') : null)
      ].filter(Boolean);

      if (orParts.length > 0) {
        conditions.push(`(${orParts.join(' OR ')})`);
      }
    }

    const queryStr = `
      SELECT l.*,
        a.name as assignee_name, a.avatar_url as assignee_avatar,
        c.name as creator_name,
        g.name as goal_name,
        EXISTS(SELECT 1 FROM sales_stage_history WHERE lead_id = l.id AND to_stage = 'demo') as had_demo_stage,
        EXISTS(SELECT 1 FROM sales_stage_history WHERE lead_id = l.id AND to_stage = 'spec_tender') as had_spec_tender_stage,
        (SELECT COUNT(*) FROM sales_lead_contacts WHERE lead_id = l.id) as contact_count,
        (SELECT COUNT(*) FROM sales_lead_contacts WHERE lead_id = l.id AND is_leverage = true) as leverage_contact_count,
        (SELECT COUNT(*) FROM sales_daily_logs WHERE lead_id = l.id) as log_count,
        (SELECT COUNT(*) FROM sales_lead_activities WHERE lead_id = l.id) as activity_count
      FROM sales_leads l
      LEFT JOIN users a ON l.assignee_id = a.id
      LEFT JOIN users c ON l.creator_id = c.id
      LEFT JOIN sales_goals g ON l.goal_id = g.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY l.updated_at DESC
    `;

    const { rows } = await db.query(queryStr, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/sales/leads/:id', auth, salesAccessOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await db.query(`
      SELECT l.*,
        a.name as assignee_name, a.avatar_url as assignee_avatar,
        c.name as creator_name,
        g.name as goal_name
      FROM sales_leads l
      LEFT JOIN users a ON l.assignee_id = a.id
      LEFT JOIN users c ON l.creator_id = c.id
      LEFT JOIN sales_goals g ON l.goal_id = g.id
      WHERE l.id = $1
    `, [id]);

    if (!rows[0]) return res.status(404).json({ error: 'Lead not found' });
    const lead = rows[0];

    // Fetch contacts
    const { rows: contacts } = await db.query(
      'SELECT * FROM sales_lead_contacts WHERE lead_id = $1 ORDER BY created_at ASC', [id]
    );

    // Fetch stage history
    const { rows: history } = await db.query(`
      SELECT h.*, u.name as changed_by_name
      FROM sales_stage_history h
      LEFT JOIN users u ON h.changed_by = u.id
      WHERE h.lead_id = $1
      ORDER BY h.created_at DESC
    `, [id]);

    // Fetch activities
    const { rows: activities } = await db.query(`
      SELECT act.*, u.name as logged_by_name
      FROM sales_lead_activities act
      LEFT JOIN users u ON act.logged_by = u.id
      WHERE act.lead_id = $1
      ORDER BY act.created_at DESC
    `, [id]);

    res.json({
      ...lead,
      contacts,
      history,
      activities
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sales/leads', auth, salesWriteOnly, async (req, res) => {
  try {
    // Quota check for sales_executive
    if (req.user.role === 'sales_executive') {
      const { rows: weekRows } = await db.query(`
        SELECT COUNT(*) as count FROM sales_leads
        WHERE creator_id = $1 AND created_at >= DATE_TRUNC('week', CURRENT_TIMESTAMP)
      `, [req.user.id]);
      const { rows: monthRows } = await db.query(`
        SELECT COUNT(*) as count FROM sales_leads
        WHERE creator_id = $1 AND created_at >= DATE_TRUNC('month', CURRENT_TIMESTAMP)
      `, [req.user.id]);

      const weekCount = parseInt(weekRows[0]?.count || '0', 10);
      const monthCount = parseInt(monthRows[0]?.count || '0', 10);

      if (weekCount >= 2 || monthCount >= 8) {
        return res.status(400).json({
          error: `Lead creation limit reached (2/week, 8/month). Current: ${weekCount} this week, ${monthCount} this month.`
        });
      }
    }

    const {
      title, description, category, goal_id, lead_value, lead_source, industry,
      product_category, priority, region, country, city, site_address,
      consultant_name, consultant_firm, consultant_email, consultant_phone,
      client_name, client_company, client_email, client_phone, client_designation,
      client_is_leverage, consultant_is_leverage, strategy,
      building_nomenclature, building_specs,
      assignee_id, start_date, expected_close_date,
      lead_source_other, industry_other, product_category_other,
      additional_customers, additional_consultants
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Lead title is required' });
    }

    const effectiveAssignee = (req.user.role === 'sales_executive')
      ? req.user.id
      : (assignee_id || req.user.id);

    if (inactiveUserIds.has(Number(effectiveAssignee))) {
      return res.status(400).json({ error: 'Cannot assign a new sales lead to an employee who has left the company.' });
    }

    const now = new Date();
    const enquiryMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const effectiveStartDate = start_date || now.toISOString().split('T')[0];

    const addCustStr = typeof additional_customers === 'string' ? additional_customers : JSON.stringify(additional_customers || []);
    const addConsStr = typeof additional_consultants === 'string' ? additional_consultants : JSON.stringify(additional_consultants || []);
    const bSpecsStr = typeof building_specs === 'string' ? building_specs : JSON.stringify(building_specs || {});

    const { rows } = await db.query(`
      INSERT INTO sales_leads (
        title, description, category, goal_id, current_stage, stage_updated_at, stage_updated_by,
        lead_value, probability_pct, lead_source, industry, product_category, priority,
        region, country, city, site_address, consultant_name, consultant_firm,
        consultant_email, consultant_phone,
        client_name, client_company, client_email, client_phone, client_designation,
        client_is_leverage, consultant_is_leverage, strategy,
        building_nomenclature, building_specs,
        assignee_id, creator_id, start_date, expected_close_date, enquiry_month,
        lead_source_other, industry_other, product_category_other,
        additional_customers, additional_consultants
      )
      VALUES ($1, $2, $3, $4, 'suspect', CURRENT_TIMESTAMP, $5, $6, 10, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36, $37, $38)
      RETURNING *
    `, [
      title.trim(), description || '', category || 'general', goal_id || null, req.user.id,
      lead_value || 0, lead_source || '', industry || '', product_category || '', priority || 'medium',
      region || '', country || 'India', city || '', site_address || '', consultant_name || '',
      consultant_firm || '', consultant_email || '', consultant_phone || '',
      client_name || '', client_company || '', client_email || '', client_phone || '', client_designation || '',
      Boolean(client_is_leverage), Boolean(consultant_is_leverage), strategy || '',
      building_nomenclature || '', bSpecsStr,
      effectiveAssignee, req.user.id, effectiveStartDate, expected_close_date || null, enquiryMonth,
      lead_source_other || '', industry_other || '', product_category_other || '',
      addCustStr, addConsStr
    ]);

    const lead = rows[0];

    // Log initial stage history
    await db.query(`
      INSERT INTO sales_stage_history (lead_id, from_stage, to_stage, was_skipped, skipped_list, probability_pct_at, lead_value_at, notes, changed_by)
      VALUES ($1, NULL, 'suspect', false, '[]', 10, $2, 'Lead created', $3)
    `, [lead.id, lead.lead_value, req.user.id]);

    // Send notifications to admins, sales managers, and assignee (deduplicated)
    const { rows: recipients } = await db.query(
      "SELECT DISTINCT id FROM users WHERE role IN ('admin', 'sales_manager') OR id = $1",
      [lead.assignee_id || 0]
    );
    for (const r of recipients) {
      if (r.id !== req.user.id) {
        await createNotification(r.id, req.user.id, `${req.user.name} created sales lead "${lead.title}"`, null, lead.id);
      }
    }

    res.status(201).json(lead);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/sales/leads/:id', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      title, description, category, goal_id, lead_value, lead_source, industry,
      product_category, priority, region, country, city, site_address,
      consultant_name, consultant_firm, consultant_email, consultant_phone,
      client_name, client_company, client_email, client_phone, client_designation,
      client_is_leverage, consultant_is_leverage, strategy,
      building_nomenclature, building_specs,
      assignee_id, start_date, expected_close_date, probability_pct,
      lead_source_other, industry_other, product_category_other,
      additional_customers, additional_consultants
    } = req.body;

    const addCustStr = additional_customers !== undefined ? (typeof additional_customers === 'string' ? additional_customers : JSON.stringify(additional_customers)) : null;
    const addConsStr = additional_consultants !== undefined ? (typeof additional_consultants === 'string' ? additional_consultants : JSON.stringify(additional_consultants)) : null;
    const bSpecsStr = building_specs !== undefined ? (typeof building_specs === 'string' ? building_specs : JSON.stringify(building_specs)) : null;

    const { rows } = await db.query(`
      UPDATE sales_leads
      SET title = COALESCE($1, title),
          description = COALESCE($2, description),
          category = COALESCE($3, category),
          goal_id = $4,
          lead_value = COALESCE($5, lead_value),
          lead_source = COALESCE($6, lead_source),
          industry = COALESCE($7, industry),
          product_category = COALESCE($8, product_category),
          priority = COALESCE($9, priority),
          region = COALESCE($10, region),
          country = COALESCE($11, country),
          city = COALESCE($12, city),
          site_address = COALESCE($13, site_address),
          consultant_name = COALESCE($14, consultant_name),
          consultant_firm = COALESCE($15, consultant_firm),
          consultant_email = COALESCE($16, consultant_email),
          consultant_phone = COALESCE($17, consultant_phone),
          client_name = COALESCE($18, client_name),
          client_company = COALESCE($19, client_company),
          client_email = COALESCE($20, client_email),
          client_phone = COALESCE($21, client_phone),
          client_designation = COALESCE($22, client_designation),
          client_is_leverage = COALESCE($23, client_is_leverage),
          consultant_is_leverage = COALESCE($24, consultant_is_leverage),
          strategy = COALESCE($25, strategy),
          building_nomenclature = COALESCE($26, building_nomenclature),
          building_specs = COALESCE($27, building_specs),
          assignee_id = COALESCE($28, assignee_id),
          start_date = COALESCE($29, start_date),
          expected_close_date = COALESCE($30, expected_close_date),
          probability_pct = COALESCE($31, probability_pct),
          lead_source_other = COALESCE($32, lead_source_other),
          industry_other = COALESCE($33, industry_other),
          product_category_other = COALESCE($34, product_category_other),
          additional_customers = COALESCE($35, additional_customers),
          additional_consultants = COALESCE($36, additional_consultants),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $37
      RETURNING *
    `, [
      title, description, category, goal_id || null, lead_value, lead_source, industry,
      product_category, priority, region, country, city, site_address,
      consultant_name, consultant_firm, consultant_email, consultant_phone,
      client_name, client_company, client_email, client_phone, client_designation,
      client_is_leverage !== undefined ? Boolean(client_is_leverage) : null,
      consultant_is_leverage !== undefined ? Boolean(consultant_is_leverage) : null,
      strategy !== undefined ? strategy : null,
      building_nomenclature !== undefined ? building_nomenclature : null,
      bSpecsStr,
      assignee_id, start_date, expected_close_date, probability_pct,
      lead_source_other, industry_other, product_category_other,
      addCustStr, addConsStr, id
    ]);

    if (!rows[0]) return res.status(404).json({ error: 'Lead not found' });
    const updatedLead = rows[0];
    if (updatedLead.assignee_id && updatedLead.assignee_id !== req.user.id) {
      await createNotification(
        updatedLead.assignee_id,
        req.user.id,
        `${req.user.name} updated / assigned sales lead "${updatedLead.title}" to you`,
        null,
        updatedLead.id
      );
    }
    res.json(updatedLead);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin-only Strategy Update Endpoint
router.put('/sales/leads/:id/strategy', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { strategy } = req.body;
    const { rows } = await db.query(
      'UPDATE sales_leads SET strategy = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
      [strategy || '', id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Lead not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update Stage Transition History Note Endpoint
router.put('/sales/leads/:id/stage-history/:historyId', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id, historyId } = req.params;
    const { notes } = req.body;
    const { rows } = await db.query(
      'UPDATE sales_stage_history SET notes = $1 WHERE id = $2 AND lead_id = $3 RETURNING *',
      [notes || '', historyId, id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Stage transition history record not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


router.delete('/sales/leads/:id', auth, adminOnly, async (req, res) => {
  try {
    const { id } = req.params;
    await db.query('DELETE FROM sales_leads WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Stage Transition Endpoint (with Skip Detection & Probability Auto-Update) ──
router.put('/sales/leads/:id/stage', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { new_stage, notes } = req.body;

    if (!STAGE_ORDER.includes(new_stage)) {
      return res.status(400).json({ error: `Invalid stage. Must be one of: ${STAGE_ORDER.join(', ')}` });
    }

    const { rows: currentRows } = await db.query('SELECT * FROM sales_leads WHERE id = $1', [id]);
    if (!currentRows[0]) return res.status(404).json({ error: 'Lead not found' });
    const lead = currentRows[0];

    const oldStage = lead.current_stage;
    if (oldStage === new_stage && !notes?.trim()) {
      return res.json(lead);
    }

    // Calculate category-aware skipped stages (stages jumped over when moving forward within a board category)
    let categoryList = [];
    if (ORDER_STAGES_LIST.includes(oldStage) && ORDER_STAGES_LIST.includes(new_stage)) {
      categoryList = ORDER_STAGES_LIST;
    } else if (BILLING_STAGES_LIST.includes(oldStage) && BILLING_STAGES_LIST.includes(new_stage)) {
      categoryList = BILLING_STAGES_LIST;
    } else if (COLLECTION_STAGES_LIST.includes(oldStage) && COLLECTION_STAGES_LIST.includes(new_stage)) {
      categoryList = COLLECTION_STAGES_LIST;
    }

    let newlySkipped = [];
    if (categoryList.length > 0) {
      const oldIdx = categoryList.indexOf(oldStage);
      const newIdx = categoryList.indexOf(new_stage);
      if (newIdx > oldIdx + 1) {
        for (let i = oldIdx + 1; i < newIdx; i++) {
          newlySkipped.push(categoryList[i]);
        }
      }
    }

    let existingSkipped = [];
    try {
      existingSkipped = JSON.parse(lead.skipped_stages || '[]');
    } catch (e) {
      existingSkipped = [];
    }

    const updatedSkippedSet = new Set([...existingSkipped, ...newlySkipped]);
    // If we later revisit a skipped stage, remove it from skipped list
    updatedSkippedSet.delete(new_stage);
    const updatedSkippedArray = Array.from(updatedSkippedSet);

    const defaultProb = STAGE_PROBABILITIES[new_stage] || 5;
    const isClosed = new_stage === 'billing' || new_stage === 'order';
    const actualCloseDate = isClosed ? new Date().toISOString().split('T')[0] : lead.actual_close_date;

    const { rows: updatedRows } = await db.query(`
      UPDATE sales_leads
      SET current_stage = $1,
          stage_updated_at = CURRENT_TIMESTAMP,
          stage_updated_by = $2,
          probability_pct = $3,
          skipped_stages = $4,
          actual_close_date = $5,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $6
      RETURNING *
    `, [new_stage, req.user.id, defaultProb, JSON.stringify(updatedSkippedArray), actualCloseDate, id]);

    const updatedLead = updatedRows[0];

    // Log history entry
    await db.query(`
      INSERT INTO sales_stage_history (lead_id, from_stage, to_stage, was_skipped, skipped_list, probability_pct_at, lead_value_at, notes, changed_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `, [
      id, oldStage, new_stage, newlySkipped.length > 0,
      JSON.stringify(newlySkipped), defaultProb, updatedLead.lead_value,
      notes || '', req.user.id
    ]);

    // Send notifications to admins, sales managers, and lead assignee (deduplicated)
    const { rows: recipients } = await db.query(
      "SELECT DISTINCT id FROM users WHERE role IN ('admin', 'sales_manager') OR id = $1",
      [lead.assignee_id || 0]
    );
    for (const r of recipients) {
      if (r.id !== req.user.id) {
        await createNotification(
          r.id,
          req.user.id,
          `${req.user.name} moved lead "${lead.title}" to ${new_stage.replace(/_/g, ' ')}`,
          null,
          id
        );
      }
    }

    res.json(updatedLead);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Admin Order Confirmation Endpoint ──
router.post('/sales/leads/:id/confirm-order', auth, salesWriteOnly, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only Admin can confirm orders' });
    }
    const { id } = req.params;
    const { rows: currentRows } = await db.query('SELECT * FROM sales_leads WHERE id = $1', [id]);
    if (!currentRows[0]) return res.status(404).json({ error: 'Lead not found' });
    const lead = currentRows[0];

    const { rows: updatedRows } = await db.query(`
      UPDATE sales_leads
      SET category = 'billing_lakshya',
          current_stage = 'proforma_invoice',
          probability_pct = 100,
          stage_updated_at = CURRENT_TIMESTAMP,
          stage_updated_by = $1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING *
    `, [req.user.id, id]);

    // Log stage history
    await db.query(`
      INSERT INTO sales_stage_history (lead_id, from_stage, to_stage, was_skipped, skipped_list, probability_pct_at, lead_value_at, notes, changed_by)
      VALUES ($1, $2, 'proforma_invoice', false, '[]', 100, $3, 'Order Confirmed by Admin - Moved to Billing Lakshya', $4)
    `, [id, lead.current_stage, lead.lead_value, req.user.id]);

    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Move Billing Lead to Collection ──
router.post('/sales/leads/:id/move-to-collection', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: currentRows } = await db.query('SELECT * FROM sales_leads WHERE id = $1', [id]);
    if (!currentRows[0]) return res.status(404).json({ error: 'Lead not found' });
    const lead = currentRows[0];

    const { rows: updatedRows } = await db.query(`
      UPDATE sales_leads
      SET category = 'collection_lakshya',
          current_stage = 'payment_due',
          probability_pct = 100,
          stage_updated_at = CURRENT_TIMESTAMP,
          stage_updated_by = $1,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING *
    `, [req.user.id, id]);

    res.json(updatedRows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/sales/leads/:id/history', auth, salesAccessOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await db.query(`
      SELECT h.*, u.name as changed_by_name
      FROM sales_stage_history h
      LEFT JOIN users u ON h.changed_by = u.id
      WHERE h.lead_id = $1
      ORDER BY h.created_at ASC
    `, [id]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Lead Contacts Endpoints ──
router.get('/sales/leads/:id/contacts', auth, salesAccessOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await db.query(
      'SELECT * FROM sales_lead_contacts WHERE lead_id = $1 ORDER BY created_at ASC', [id]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sales/leads/:id/contacts', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { contact_name, contact_role, contact_email, contact_phone, company_name, is_leverage, notes } = req.body;

    if (!contact_name || !contact_name.trim()) {
      return res.status(400).json({ error: 'Contact name is required' });
    }

    const { rows } = await db.query(`
      INSERT INTO sales_lead_contacts (lead_id, contact_name, contact_role, contact_email, contact_phone, company_name, is_leverage, notes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [id, contact_name.trim(), contact_role || '', contact_email || '', contact_phone || '', company_name || '', is_leverage === true, notes || '']);

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/sales/leads/:id/contacts/:cid', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id, cid } = req.params;
    const { contact_name, contact_role, contact_email, contact_phone, company_name, is_leverage, notes } = req.body;

    const { rows } = await db.query(`
      UPDATE sales_lead_contacts
      SET contact_name = COALESCE($1, contact_name),
          contact_role = COALESCE($2, contact_role),
          contact_email = COALESCE($3, contact_email),
          contact_phone = COALESCE($4, contact_phone),
          company_name = COALESCE($5, company_name),
          is_leverage = COALESCE($6, is_leverage),
          notes = COALESCE($7, notes)
      WHERE id = $8 AND lead_id = $9
      RETURNING *
    `, [contact_name, contact_role, contact_email, contact_phone, company_name, is_leverage, notes, cid, id]);

    if (!rows[0]) return res.status(404).json({ error: 'Contact not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/sales/leads/:id/contacts/:cid', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id, cid } = req.params;
    await db.query('DELETE FROM sales_lead_contacts WHERE id = $1 AND lead_id = $2', [cid, id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Daily Progress Logs (Achievements) Endpoints ──
router.get('/sales/leads/:id/daily-logs', auth, salesAccessOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: logs } = await db.query(`
      SELECT l.*, u.name as user_name, u.avatar_url as user_avatar
      FROM sales_daily_logs l
      LEFT JOIN users u ON l.user_id = u.id
      WHERE l.lead_id = $1
      ORDER BY l.log_date DESC, l.created_at DESC
    `, [id]);

    for (const log of logs) {
      const { rows: comments } = await db.query(`
        SELECT c.*, u.name as user_name, u.avatar_url as user_avatar
        FROM sales_daily_log_comments c
        LEFT JOIN users u ON c.user_id = u.id
        WHERE c.log_id = $1
        ORDER BY c.created_at ASC
      `, [log.id]);
      log.comments = comments;
    }

    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sales/leads/:id/daily-logs', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { log_date, content } = req.body;

    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Daily log content is required' });
    }

    const targetDate = log_date || new Date().toISOString().split('T')[0];

    const { rows } = await db.query(`
      INSERT INTO sales_daily_logs (lead_id, user_id, log_date, content)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (lead_id, user_id, log_date)
      DO UPDATE SET content = EXCLUDED.content, updated_at = CURRENT_TIMESTAMP
      RETURNING *
    `, [id, req.user.id, targetDate, content.trim()]);

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/sales/leads/:id/daily-logs/:logId', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id, logId } = req.params;
    const { rows } = await db.query('SELECT user_id FROM sales_daily_logs WHERE id = $1 AND lead_id = $2', [logId, id]);
    if (!rows[0]) return res.status(404).json({ error: 'Daily log not found' });
    if (rows[0].user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Can only delete own daily logs' });
    }
    await db.query('DELETE FROM sales_daily_logs WHERE id = $1', [logId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sales/leads/:id/daily-logs/:logId/comments', auth, salesWriteOnly, async (req, res) => {
  try {
    const { logId } = req.params;
    const { comment_text } = req.body;

    if (!comment_text || !comment_text.trim()) {
      return res.status(400).json({ error: 'Comment text is required' });
    }

    const { rows } = await db.query(`
      INSERT INTO sales_daily_log_comments (log_id, user_id, comment_text)
      VALUES ($1, $2, $3)
      RETURNING *
    `, [logId, req.user.id, comment_text.trim()]);

    const { rows: commentWithUser } = await db.query(`
      SELECT c.*, u.name as user_name, u.avatar_url as user_avatar
      FROM sales_daily_log_comments c
      LEFT JOIN users u ON c.user_id = u.id
      WHERE c.id = $1
    `, [rows[0].id]);

    res.status(201).json(commentWithUser[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Sales Lead Problems & Leverage Interactive Endpoints ──
router.get('/sales/leads/:id/problems', auth, salesAccessOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: problems } = await db.query(`
      SELECT p.*, u.name as author_name, u.role as author_role
      FROM sales_lead_problems p
      LEFT JOIN users u ON p.user_id = u.id
      WHERE p.lead_id = $1
      ORDER BY p.created_at DESC
    `, [id]);

    for (const prob of problems) {
      const { rows: replies } = await db.query(`
        SELECT r.*, u.name as author_name, u.role as author_role
        FROM sales_lead_problem_replies r
        LEFT JOIN users u ON r.user_id = u.id
        WHERE r.problem_id = $1
        ORDER BY r.created_at ASC
      `, [prob.id]);
      prob.replies = replies;
    }

    res.json(problems);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sales/leads/:id/problems', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { issue_type, title, description } = req.body;

    if (!title || !title.trim() || !description || !description.trim()) {
      return res.status(400).json({ error: 'Title and description are required' });
    }

    const validIssueType = ['problem', 'leverage_request', 'general_issue'].includes(issue_type) ? issue_type : 'problem';

    const { rows } = await db.query(`
      INSERT INTO sales_lead_problems (lead_id, user_id, issue_type, title, description, status)
      VALUES ($1, $2, $3, $4, $5, 'open')
      RETURNING *
    `, [id, req.user.id, validIssueType, title.trim(), description.trim()]);

    const newProblem = rows[0];
    newProblem.author_name = req.user.name;
    newProblem.author_role = req.user.role;
    newProblem.replies = [];

    // Send notifications to admins, sales managers, and lead assignee (deduplicated)
    const { rows: leadRows } = await db.query('SELECT title, assignee_id FROM sales_leads WHERE id = $1', [id]);
    if (leadRows[0]) {
      const { rows: recipients } = await db.query(
        "SELECT DISTINCT id FROM users WHERE role IN ('admin', 'sales_manager') OR id = $1",
        [leadRows[0].assignee_id || 0]
      );
      const msgTag = validIssueType === 'leverage_request' ? 'Leverage Request' : validIssueType === 'problem' ? 'Project Blocker' : 'Issue';
      for (const r of recipients) {
        if (r.id !== req.user.id) {
          await createNotification(
            r.id,
            req.user.id,
            `New ${msgTag} on "${leadRows[0].title}": ${title.trim()}`,
            null,
            id
          );
        }
      }
    }

    res.status(201).json(newProblem);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/sales/leads/:id/problems/:problemId/status', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id, problemId } = req.params;
    const { status } = req.body;

    if (!['open', 'in_progress', 'resolved'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const { rows } = await db.query(`
      UPDATE sales_lead_problems
      SET status = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND lead_id = $3
      RETURNING *
    `, [status, problemId, id]);

    if (!rows[0]) return res.status(404).json({ error: 'Problem not found' });
    const updatedProblem = rows[0];

    // Send notifications on status update to problem creator, lead assignee, and admins
    const { rows: leadRows } = await db.query('SELECT title, assignee_id FROM sales_leads WHERE id = $1', [id]);
    const leadTitle = leadRows[0]?.title || '';
    const { rows: recipients } = await db.query(
      "SELECT DISTINCT id FROM users WHERE role IN ('admin', 'sales_manager') OR id = $1 OR id = $2",
      [updatedProblem.user_id, leadRows[0]?.assignee_id || 0]
    );
    for (const r of recipients) {
      if (r.id !== req.user.id) {
        await createNotification(
          r.id,
          req.user.id,
          `${req.user.name} marked issue "${updatedProblem.title}" as ${status.replace('_', ' ')} on "${leadTitle}"`,
          null,
          id
        );
      }
    }

    res.json(updatedProblem);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sales/leads/:id/problems/:problemId/replies', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id, problemId } = req.params;
    const { reply_text } = req.body;

    if (!reply_text || !reply_text.trim()) {
      return res.status(400).json({ error: 'Reply text is required' });
    }

    const { rows: probRows } = await db.query('SELECT user_id, lead_id, title FROM sales_lead_problems WHERE id = $1', [problemId]);
    if (!probRows[0]) return res.status(404).json({ error: 'Problem not found' });

    // Validate that the problem belongs to the lead specified in the URL path
    if (probRows[0].lead_id !== parseInt(id, 10)) {
      return res.status(400).json({ error: 'Problem does not belong to this sales lead' });
    }

    const { rows } = await db.query(`
      INSERT INTO sales_lead_problem_replies (problem_id, user_id, reply_text)
      VALUES ($1, $2, $3)
      RETURNING *
    `, [problemId, req.user.id, reply_text.trim()]);

    const newReply = rows[0];
    newReply.author_name = req.user.name;
    newReply.author_role = req.user.role;

    // Send notifications to problem creator, lead assignee, and admins (deduplicated)
    const { rows: leadRows } = await db.query('SELECT title, assignee_id FROM sales_leads WHERE id = $1', [probRows[0].lead_id]);
    const leadTitle = leadRows[0]?.title || '';
    const { rows: recipients } = await db.query(
      "SELECT DISTINCT id FROM users WHERE role IN ('admin', 'sales_manager') OR id = $1 OR id = $2",
      [probRows[0].user_id, leadRows[0]?.assignee_id || 0]
    );
    for (const r of recipients) {
      if (r.id !== req.user.id) {
        await createNotification(
          r.id,
          req.user.id,
          `${req.user.name} replied to issue "${probRows[0].title}" on "${leadTitle}"`,
          null,
          probRows[0].lead_id
        );
      }
    }

    res.status(201).json(newReply);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/sales/leads/:id/problems/:problemId', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id, problemId } = req.params;
    const { rows } = await db.query('SELECT user_id FROM sales_lead_problems WHERE id = $1 AND lead_id = $2', [problemId, id]);
    if (!rows[0]) return res.status(404).json({ error: 'Problem not found' });

    if (rows[0].user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Can only delete own problem posts' });
    }

    await db.query('DELETE FROM sales_lead_problems WHERE id = $1', [problemId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});



// ── Lead Activities & Timeline Endpoints ──
router.post('/sales/leads/:id/activities', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id } = req.params;
    const { activity_type, negative_reason, title, description, probability_change, activity_date } = req.body;

    if (!activity_type || !description || !description.trim()) {
      return res.status(400).json({ error: 'Activity type and description are required' });
    }

    const { rows: leadRows } = await db.query('SELECT current_stage, probability_pct FROM sales_leads WHERE id = $1', [id]);
    if (!leadRows[0]) return res.status(404).json({ error: 'Lead not found' });
    const lead = leadRows[0];

    const changeVal = parseInt(probability_change || 0, 10);
    const dateVal = activity_date || new Date().toISOString().split('T')[0];

    const { rows } = await db.query(`
      INSERT INTO sales_lead_activities (lead_id, activity_type, negative_reason, stage_at_time, title, description, probability_change, logged_by, activity_date)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
    `, [id, activity_type, negative_reason || '', lead.current_stage, title || '', description.trim(), changeVal, req.user.id, dateVal]);

    // Update lead probability if changed
    if (changeVal !== 0) {
      const newProb = Math.max(0, Math.min(100, (lead.probability_pct || 0) + changeVal));
      await db.query('UPDATE sales_leads SET probability_pct = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2', [newProb, id]);
    }

    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/sales/leads/:id/activities/:activityId', auth, salesWriteOnly, async (req, res) => {
  try {
    const { id, activityId } = req.params;
    const { activity_type, negative_reason, title, description, probability_change, activity_date } = req.body;

    if (!activity_type || !description || !description.trim()) {
      return res.status(400).json({ error: 'Activity type and description are required' });
    }

    const changeVal = parseInt(probability_change || 0, 10);
    const dateVal = activity_date || new Date().toISOString().split('T')[0];

    const { rows } = await db.query(`
      UPDATE sales_lead_activities
      SET activity_type = $1,
          negative_reason = $2,
          title = $3,
          description = $4,
          probability_change = $5,
          activity_date = $6
      WHERE id = $7 AND lead_id = $8
      RETURNING *
    `, [activity_type, negative_reason || '', title || '', description.trim(), changeVal, dateVal, activityId, id]);

    if (!rows[0]) return res.status(404).json({ error: 'Activity record not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Sales Stats & Monthly Report Endpoint ──
router.get('/sales/stats', auth, salesAccessOnly, async (req, res) => {
  try {
    const { month, assignee_id } = req.query; // YYYY-MM
    const currentMonth = month || new Date().toISOString().slice(0, 7);
    const targetAssigneeId = assignee_id || (req.user.role !== 'admin' && req.user.role !== 'manager' ? req.user.id : null);

    // Total counts and values
    const { rows: overall } = targetAssigneeId
      ? await db.query(`
          SELECT
            COUNT(*) as total_leads,
            COUNT(CASE WHEN LOWER(COALESCE(priority, '')) != 'lost' THEN 1 END) as active_leads,
            COUNT(CASE WHEN LOWER(COALESCE(priority, '')) = 'lost' THEN 1 END) as lost_leads,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(priority, '')) != 'lost' THEN lead_value ELSE 0 END), 0) as total_pipeline_value,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(priority, '')) = 'lost' THEN lead_value ELSE 0 END), 0) as lost_pipeline_value,
            COALESCE(ROUND(AVG(CASE WHEN LOWER(COALESCE(priority, '')) != 'lost' THEN probability_pct END), 1), 0) as avg_probability,
            COUNT(CASE WHEN current_stage IN ('order', 'billing') THEN 1 END) as won_leads,
            COALESCE(SUM(CASE WHEN current_stage IN ('order', 'billing') THEN lead_value ELSE 0 END), 0) as won_value
          FROM sales_leads
          WHERE assignee_id = $1
        `, [targetAssigneeId])
      : await db.query(`
          SELECT
            COUNT(*) as total_leads,
            COUNT(CASE WHEN LOWER(COALESCE(priority, '')) != 'lost' THEN 1 END) as active_leads,
            COUNT(CASE WHEN LOWER(COALESCE(priority, '')) = 'lost' THEN 1 END) as lost_leads,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(priority, '')) != 'lost' THEN lead_value ELSE 0 END), 0) as total_pipeline_value,
            COALESCE(SUM(CASE WHEN LOWER(COALESCE(priority, '')) = 'lost' THEN lead_value ELSE 0 END), 0) as lost_pipeline_value,
            COALESCE(ROUND(AVG(CASE WHEN LOWER(COALESCE(priority, '')) != 'lost' THEN probability_pct END), 1), 0) as avg_probability,
            COUNT(CASE WHEN current_stage IN ('order', 'billing') THEN 1 END) as won_leads,
            COALESCE(SUM(CASE WHEN current_stage IN ('order', 'billing') THEN lead_value ELSE 0 END), 0) as won_value
          FROM sales_leads
        `);

    // Counts per stage
    const { rows: stageCounts } = targetAssigneeId
      ? await db.query(`
          SELECT current_stage, COUNT(*) as count, COALESCE(SUM(lead_value), 0) as total_value
          FROM sales_leads
          WHERE assignee_id = $1
          GROUP BY current_stage
        `, [targetAssigneeId])
      : await db.query(`
          SELECT current_stage, COUNT(*) as count, COALESCE(SUM(lead_value), 0) as total_value
          FROM sales_leads
          GROUP BY current_stage
        `);

    // Monthly new leads vs carried over
    const { rows: monthlyNew } = targetAssigneeId
      ? await db.query(`
          SELECT COUNT(*) as new_leads_count, COALESCE(SUM(lead_value), 0) as new_leads_value
          FROM sales_leads
          WHERE enquiry_month = $1 AND assignee_id = $2
        `, [currentMonth, targetAssigneeId])
      : await db.query(`
          SELECT COUNT(*) as new_leads_count, COALESCE(SUM(lead_value), 0) as new_leads_value
          FROM sales_leads
          WHERE enquiry_month = $1
        `, [currentMonth]);

    // Salesperson performance table
    const { rows: reps } = targetAssigneeId
      ? await db.query(`
          SELECT u.id, u.name, u.role,
            COUNT(l.id) as active_leads,
            COALESCE(SUM(l.lead_value), 0) as total_value,
            COUNT(CASE WHEN l.current_stage IN ('order', 'billing') THEN 1 END) as won_leads,
            COALESCE(ROUND(AVG(l.probability_pct), 0), 0) as avg_prob
          FROM users u
          LEFT JOIN sales_leads l ON l.assignee_id = u.id
          WHERE u.id = $1
          GROUP BY u.id, u.name, u.role
          ORDER BY total_value DESC
        `, [targetAssigneeId])
      : await db.query(`
          SELECT u.id, u.name, u.role,
            COUNT(l.id) as active_leads,
            COALESCE(SUM(l.lead_value), 0) as total_value,
            COUNT(CASE WHEN l.current_stage IN ('order', 'billing') THEN 1 END) as won_leads,
            COALESCE(ROUND(AVG(l.probability_pct), 0), 0) as avg_prob
          FROM users u
          LEFT JOIN sales_leads l ON l.assignee_id = u.id
          WHERE u.role IN ('sales_manager', 'sales_executive') OR u.can_access_sales = true
          GROUP BY u.id, u.name, u.role
          ORDER BY total_value DESC
        `);

    // Stale leads (>30 days without stage update)
    const { rows: staleLeads } = targetAssigneeId
      ? await db.query(`
          SELECT l.id, l.title, l.current_stage, l.stage_updated_at, l.lead_value, u.name as assignee_name
          FROM sales_leads l
          LEFT JOIN users u ON l.assignee_id = u.id
          WHERE l.current_stage NOT IN ('order', 'billing')
            AND l.stage_updated_at < CURRENT_TIMESTAMP - INTERVAL '30 days'
            AND l.assignee_id = $1
          ORDER BY l.stage_updated_at ASC
        `, [targetAssigneeId])
      : await db.query(`
          SELECT l.id, l.title, l.current_stage, l.stage_updated_at, l.lead_value, u.name as assignee_name
          FROM sales_leads l
          LEFT JOIN users u ON l.assignee_id = u.id
          WHERE l.current_stage NOT IN ('order', 'billing')
            AND l.stage_updated_at < CURRENT_TIMESTAMP - INTERVAL '30 days'
          ORDER BY l.stage_updated_at ASC
        `);

    res.json({
      month: currentMonth,
      summary: overall[0],
      stage_breakdown: stageCounts,
      monthly_new: monthlyNew[0],
      representatives: reps,
      stale_leads: staleLeads
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── MONTHLY EMPLOYEE VARIABLE PAY RATINGS (1 = Highest, 5 = Lowest) ───
router.use('/ratings', createRatingsRouter({ db, auth, adminOnly, createNotification }));

// ─── MONTHLY EMPLOYEE TARGETS (Standalone, Private, Manual Actuals) ────
router.use('/targets', createTargetsRouter({ db, auth, adminOnly, createNotification }));

export default router;

